import { NextResponse, type NextRequest } from "next/server";
import { isUuid, requireTrainerForClient } from "@/lib/auth/guards";

/**
 * Notas privadas del entrenador sobre un cliente. Solo entrenadores; la
 * tabla no tiene políticas RLS para clientes (ver migración).
 */
type DbError = { code?: string; message?: string } | null;
const missingTable = (e: DbError) => !!e && (e.code === "42P01" || e.code === "PGRST205" || /notas_entrenador/.test(e.message ?? ""));
const pending = () =>
  NextResponse.json({ error: "Las notas privadas requieren aplicar la migración 20261214120000_notas_entrenador." }, { status: 503 });

export async function GET(request: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const { userId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  const { data, error } = await auth.value.db
    .from("notas_entrenador")
    .select("id, texto, autor_id, created_at, updated_at")
    .eq("cliente_id", userId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (missingTable(error)) return pending();
  if (error) return NextResponse.json({ error: "No se pudieron cargar las notas" }, { status: 500 });
  return NextResponse.json({ notas: data ?? [] }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const { userId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  let texto: unknown;
  try {
    texto = ((await request.json()) as { texto?: unknown }).texto;
  } catch {
    return NextResponse.json({ error: "JSON no válido" }, { status: 400 });
  }
  if (typeof texto !== "string" || texto.trim().length === 0 || texto.length > 4000) {
    return NextResponse.json({ error: "La nota debe tener entre 1 y 4000 caracteres" }, { status: 400 });
  }
  const { data, error } = await auth.value.db
    .from("notas_entrenador")
    .insert({ cliente_id: userId, autor_id: auth.value.user.id, texto: texto.trim() })
    .select("id, texto, autor_id, created_at, updated_at")
    .single();
  if (missingTable(error)) return pending();
  if (error || !data) return NextResponse.json({ error: "No se pudo guardar la nota" }, { status: 500 });
  return NextResponse.json({ nota: data });
}

export async function DELETE(request: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const { userId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  const id = new URL(request.url).searchParams.get("id");
  if (!isUuid(id)) return NextResponse.json({ error: "id no válido" }, { status: 400 });
  const { data, error } = await auth.value.db
    .from("notas_entrenador")
    .delete()
    .eq("id", id)
    .eq("cliente_id", userId)
    .select("id");
  if (missingTable(error)) return pending();
  if (error) return NextResponse.json({ error: "No se pudo borrar" }, { status: 500 });
  if (!data || (data as unknown[]).length === 0) return NextResponse.json({ error: "Nota no encontrada" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
