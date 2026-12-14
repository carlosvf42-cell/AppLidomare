import { NextResponse, type NextRequest } from "next/server";
import { requireTrainerForClient } from "@/lib/auth/guards";
import { insertBlocks } from "../../route";




export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ userId: string; entrenoId: string }> }
) {
  const auth = await requireTrainerForClient(request, (await ctx.params).userId);
  if (!auth.ok) return auth.response;
  try {
    const { userId, entrenoId } = await ctx.params;
    const body = await request.json();
    const supabase = auth.value.db;

    const { data: entreno } = await supabase
      .from("entrenos_antifragil")
      .select("id, user_id")
      .eq("id", entrenoId)
      .maybeSingle();
    if (!entreno || entreno.user_id !== userId) {
      return NextResponse.json({ error: "Entreno no encontrado" }, { status: 404 });
    }

    const bloque = body.bloque;
    if (!bloque || !bloque.kind) {
      return NextResponse.json({ error: "Falta bloque" }, { status: 400 });
    }

    const counts = await Promise.all([
      supabase.from("bloques_fuerza").select("orden").eq("entreno_id", entrenoId),
      supabase.from("bloques_cardio").select("orden").eq("entreno_id", entrenoId),
      supabase.from("bloques_funcional").select("orden").eq("entreno_id", entrenoId),
    ]);
    const allOrdenes = [
      ...(counts[0].data ?? []).map((r: any) => r.orden),
      ...(counts[1].data ?? []).map((r: any) => r.orden),
      ...(counts[2].data ?? []).map((r: any) => r.orden),
    ];
    const nextOrden = allOrdenes.length === 0 ? 0 : Math.max(...allOrdenes) + 1;

    const result = await insertBlocks(supabase, entrenoId, [{ ...bloque, orden: nextOrden }]);
    if (result.error) return NextResponse.json({ error: result.error }, { status: 500 });

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Error desconocido" }, { status: 500 });
  }
}
