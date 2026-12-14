import { NextResponse, type NextRequest } from "next/server";
import { isUuid, requireTrainerForClient, type TrainerCtx } from "@/lib/auth/guards";
import { buildSessionRows, PayloadError, type AllowedIds } from "@/lib/antifragil/sessionPayload";
import { loadEntrenoIds } from "@/lib/antifragil/entrenoIds";

/**
 * Series completadas de una sesión GUARDADA de este cliente, por ejercicio
 * de catálogo. Se usa para precargar "Duplicar sesión anterior".
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ userId: string; sesionId: string }> }) {
  const { userId, sesionId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  if (!isUuid(sesionId)) return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  const db = auth.value.db;
  const { data: ses, error: sesError } = await db.from("sesiones").select("id, user_id, fecha, completada, entreno_id, origen").eq("id", sesionId).maybeSingle();
  if (sesError) return NextResponse.json({ error: "No se pudo verificar la sesión" }, { status: 500 });
  if (!ses || ses.user_id !== userId) return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  if (new URL(request.url).searchParams.get("estado") === "1") {
    if (ses.origen !== "admin") return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
    return NextResponse.json({ completada: ses.completada, entreno_id: ses.entreno_id }, { headers: { "Cache-Control": "no-store" } });
  }
  if (!ses.completada) return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  const { data, error } = await db
    .from("series_realizadas")
    .select("ejercicio_catalogo_id, numero_serie, peso, repeticiones, completada")
    .eq("sesion_id", sesionId)
    .eq("completada", true);
  if (error) return NextResponse.json({ error: "No se pudieron leer las series" }, { status: 500 });
  const porEjercicio: Record<string, Array<{ numero_serie: number; peso: number | null; repeticiones: number | null }>> = {};
  for (const r of (data ?? []) as Array<{ ejercicio_catalogo_id: string | null; numero_serie: number; peso: number | null; repeticiones: number | null }>) {
    if (!r.ejercicio_catalogo_id) continue;
    (porEjercicio[r.ejercicio_catalogo_id] ??= []).push({ numero_serie: r.numero_serie, peso: r.peso, repeticiones: r.repeticiones });
  }
  for (const k of Object.keys(porEjercicio)) porEjercicio[k].sort((a, b) => a.numero_serie - b.numero_serie);
  return NextResponse.json({ fecha: ses.fecha, porEjercicio });
}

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

/**
 * Descarta una sesión en vivo SIN TERMINAR. Nunca toca una sesión guardada
 * (completada=true → 409) ni el histórico. Borra los restos de un guardado
 * a medias de esta sesión y la propia fila pendiente; así deja de contar
 * como activa en el panel y en la ficha. No inicia nada nuevo.
 * Si el entreno era un "Entrenar ahora" vacío (sin nombre, sin bloques y sin
 * más sesiones) también se elimina, para no dejar un programado fantasma.
 */
export async function DELETE(request: NextRequest, ctx: { params: Promise<{ userId: string; sesionId: string }> }) {
  const { userId, sesionId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  if (!isUuid(sesionId)) return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  const db = auth.value.db;

  const { data: ses, error: sesError } = await db
    .from("sesiones")
    .select("id, user_id, entreno_id, completada, origen")
    .eq("id", sesionId)
    .maybeSingle();
  if (sesError) return NextResponse.json({ error: "No se pudo verificar la sesión" }, { status: 500 });
  if (!ses || ses.user_id !== userId || ses.origen !== "admin") {
    return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  }
  if (ses.completada) {
    return NextResponse.json({ error: "Esta sesión ya está guardada y no se puede descartar." }, { status: 409 });
  }

  for (const tabla of ["series_realizadas", "series_cardio_antifragil", "registros_funcional"]) {
    const { error } = await db.from(tabla).delete().eq("sesion_id", sesionId);
    if (error) return NextResponse.json({ error: `No se pudo descartar la sesión (${tabla})` }, { status: 500 });
  }
  // Condición completada=false en el propio borrado: si otro dispositivo la
  // acaba de guardar, no se borra.
  const { data: borradas, error: delErr } = await db
    .from("sesiones")
    .delete()
    .eq("id", sesionId)
    .eq("user_id", userId)
    .eq("completada", false)
    .select("id");
  if (delErr) return NextResponse.json({ error: "No se pudo descartar la sesión" }, { status: 500 });
  if (!borradas || borradas.length === 0) {
    return NextResponse.json({ error: "Esta sesión ya está guardada y no se puede descartar." }, { status: 409 });
  }

  let entrenoEliminado = false;
  const entrenoId = typeof ses.entreno_id === "string" ? ses.entreno_id : null;
  if (entrenoId) {
    try {
      entrenoEliminado = await eliminarEntrenoVacio(db, userId, entrenoId);
    } catch {
      // La sesión ya está descartada; el entreno vacío se puede borrar a mano.
    }
  }
  return NextResponse.json({ ok: true, entreno_eliminado: entrenoEliminado }, { headers: { "Cache-Control": "no-store" } });
}

async function eliminarEntrenoVacio(db: TrainerCtx["db"], userId: string, entrenoId: string): Promise<boolean> {
  const { data: ent } = await db
    .from("entrenos_antifragil")
    .select("id, user_id, nombre, estado")
    .eq("id", entrenoId)
    .maybeSingle();
  if (!ent || ent.user_id !== userId || ent.estado !== "programado") return false;
  if (typeof ent.nombre === "string" && ent.nombre.trim() !== "") return false;
  const [f, c, fu, s] = await Promise.all([
    db.from("bloques_fuerza").select("id").eq("entreno_id", entrenoId).limit(1),
    db.from("bloques_cardio").select("id").eq("entreno_id", entrenoId).limit(1),
    db.from("bloques_funcional").select("id").eq("entreno_id", entrenoId).limit(1),
    db.from("sesiones").select("id").eq("entreno_id", entrenoId).limit(1),
  ]);
  if (f.error || c.error || fu.error || s.error) return false;
  if ((f.data ?? []).length || (c.data ?? []).length || (fu.data ?? []).length || (s.data ?? []).length) return false;
  const { error } = await db.from("entrenos_antifragil").delete().eq("id", entrenoId).eq("user_id", userId);
  return !error;
}
