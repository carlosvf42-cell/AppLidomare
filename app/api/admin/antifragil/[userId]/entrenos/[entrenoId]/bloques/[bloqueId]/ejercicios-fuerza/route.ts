import { NextResponse, type NextRequest } from "next/server";
import { requireTrainerForClient } from "@/lib/auth/guards";




export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ userId: string; entrenoId: string; bloqueId: string }> }
) {
  const auth = await requireTrainerForClient(request, (await ctx.params).userId);
  if (!auth.ok) return auth.response;
  try {
    const { userId, entrenoId, bloqueId } = await ctx.params;
    const body = await request.json();
    const supabase = auth.value.db;

    const { data: bloque } = await supabase
      .from("bloques_fuerza")
      .select("id, entreno_id, entrenos_antifragil!inner(user_id)")
      .eq("id", bloqueId)
      .eq("entreno_id", entrenoId)
      .maybeSingle();
    if (!bloque || (bloque as any).entrenos_antifragil?.user_id !== userId) {
      return NextResponse.json({ error: "Bloque no encontrado" }, { status: 404 });
    }

    const { data: existing } = await supabase
      .from("ejercicios_fuerza")
      .select("orden")
      .eq("bloque_id", bloqueId);
    const nextOrden = (existing ?? []).length === 0 ? 0 : Math.max(...(existing ?? []).map((r: any) => r.orden)) + 1;

    const { data, error } = await supabase
      .from("ejercicios_fuerza")
      .insert({
        bloque_id: bloqueId,
        orden: nextOrden,
        ejercicio_id: body.ejercicio_id ?? null,
        nombre_ejercicio: body.nombre_ejercicio || null,
        series_objetivo: body.series_objetivo ?? 3,
        reps_objetivo: body.reps_objetivo ?? 10,
      })
      .select("id")
      .single();
    if (error || !data) return NextResponse.json({ error: error?.message ?? "No se pudo crear" }, { status: 500 });

    return NextResponse.json({ id: data.id });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Error desconocido" }, { status: 500 });
  }
}
