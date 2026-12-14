import { NextResponse, type NextRequest } from "next/server";
import { isUuid, requireTrainerForClient } from "@/lib/auth/guards";
import { buildSessionRows, PayloadError, type AllowedIds } from "@/lib/antifragil/sessionPayload";
import { loadEntrenoIds } from "@/lib/antifragil/entrenoIds";

/**
 * Guarda (finaliza) una sesión en vivo. Repetible: si un intento anterior
 * falló a medias (red), se borra lo insertado y se reinserta; la sesión se
 * marca completada AL FINAL. Una sesión ya completada no se toca.
 */
export async function PATCH(
  request: NextRequest,
  ctx: { params: Promise<{ userId: string; sesionId: string }> }
) {
  const { userId, sesionId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  if (!isUuid(sesionId)) return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  const supabase = auth.value.db;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON no válido" }, { status: 400 });
  }

  const { data: sesion } = await supabase
    .from("sesiones")
    .select("id, user_id, entreno_id, completada")
    .eq("id", sesionId)
    .eq("origen", "admin")
    .maybeSingle();
  if (!sesion || sesion.user_id !== userId) {
    return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  }
  if (sesion.completada) return NextResponse.json({ ok: true, already: true });

  let allowed: AllowedIds;
  try {
    allowed = await loadEntrenoIds(supabase, sesion.entreno_id as string);
  } catch {
    return NextResponse.json({ error: "No se pudo leer el entreno" }, { status: 500 });
  }

  let rows;
  try {
    rows = buildSessionRows(body, allowed);
  } catch (e) {
    if (e instanceof PayloadError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }

  let wellnessId: string | null = null;
  if (isUuid(body.wellness_entry_id)) {
    const { data: w } = await supabase
      .from("wellness_entries")
      .select("id, user_id")
      .eq("id", body.wellness_entry_id)
      .maybeSingle();
    if (w && w.user_id === userId) wellnessId = w.id as string;
  }

  for (const tabla of ["series_realizadas", "series_cardio_antifragil", "registros_funcional"]) {
    const { error } = await supabase.from(tabla).delete().eq("sesion_id", sesionId);
    if (error) return NextResponse.json({ error: `No se pudo preparar el guardado (${tabla})` }, { status: 500 });
  }
  if (rows.seriesFuerza.length > 0) {
    const { error } = await supabase
      .from("series_realizadas")
      .insert(rows.seriesFuerza.map((s) => ({ ...s, sesion_id: sesionId, ejercicio_id: null })));
    if (error) return NextResponse.json({ error: "No se pudieron guardar las series" }, { status: 500 });
  }
  if (rows.seriesCardio.length > 0) {
    const { error } = await supabase.from("series_cardio_antifragil").insert(rows.seriesCardio.map((s) => ({ ...s, sesion_id: sesionId })));
    if (error) return NextResponse.json({ error: "No se pudieron guardar las rondas" }, { status: 500 });
  }
  if (rows.registrosFuncional.length > 0) {
    const { error } = await supabase.from("registros_funcional").insert(rows.registrosFuncional.map((r) => ({ ...r, sesion_id: sesionId })));
    if (error) return NextResponse.json({ error: "No se pudieron guardar los registros" }, { status: 500 });
  }

  const { error: updErr } = await supabase
    .from("sesiones")
    .update({ ...rows.resumen, completada: true, wellness_entry_id: wellnessId })
    .eq("id", sesionId)
    .eq("completada", false);
  if (updErr) return NextResponse.json({ error: "No se pudo cerrar la sesión" }, { status: 500 });

  await supabase
    .from("entrenos_antifragil")
    .update({ estado: "completado", updated_at: new Date().toISOString() })
    .eq("id", sesion.entreno_id);

  return NextResponse.json({ ok: true });
}
