import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Copia la ESTRUCTURA de un entreno (bloques y ejercicios objetivo) en un
 * entreno nuevo "programado" del mismo cliente. No copia sesiones ni
 * series realizadas: los datos históricos no se duplican.
 * Si algo falla a mitad, borra el entreno nuevo (no deja huérfanos).
 */
export async function duplicateEntreno(
  db: SupabaseClient,
  opts: { userId: string; sourceEntrenoId: string; createdBy: string }
): Promise<{ id: string } | { error: string; status: 404 | 500 }> {
  const { data: source } = await db
    .from("entrenos_antifragil")
    .select("id, user_id, nombre")
    .eq("id", opts.sourceEntrenoId)
    .eq("user_id", opts.userId)
    .maybeSingle();
  if (!source) return { error: "Entreno no encontrado", status: 404 };

  const { data: nuevo, error: newErr } = await db
    .from("entrenos_antifragil")
    .insert({ user_id: opts.userId, created_by: opts.createdBy, nombre: source.nombre, estado: "programado", duplicado_de: source.id })
    .select("id")
    .single();
  if (newErr || !nuevo) return { error: "No se pudo duplicar", status: 500 };
  const newId = nuevo.id as string;

  const fail = async (msg: string) => {
    const funcs = await db.from("bloques_funcional").select("id").eq("entreno_id", newId);
    const fIds = ((funcs.data ?? []) as Array<{ id: string }>).map((b) => b.id);
    if (fIds.length) await db.from("ejercicios_funcional").delete().in("bloque_id", fIds);
    await db.from("bloques_fuerza").delete().eq("entreno_id", newId);
    await db.from("bloques_cardio").delete().eq("entreno_id", newId);
    await db.from("bloques_funcional").delete().eq("entreno_id", newId);
    await db.from("entrenos_antifragil").delete().eq("id", newId);
    return { error: msg, status: 500 as const };
  };

  const [fuerzaRes, cardioRes, funcRes] = await Promise.all([
    db.from("bloques_fuerza").select("id, orden, nombre, nota_admin").eq("entreno_id", source.id),
    db
      .from("bloques_cardio")
      .select("orden, nombre, maquina, modo, distancia_metros, calorias_total, watts_objetivo, rondas, duracion_accion_seg, duracion_descanso_seg, calorias_por_ronda, nota_admin")
      .eq("entreno_id", source.id),
    db.from("bloques_funcional").select("id, orden, nombre, formato, tiempo_minutos, duracion_accion_seg, duracion_descanso_seg, nota_admin").eq("entreno_id", source.id),
  ]);
  if (fuerzaRes.error || cardioRes.error || funcRes.error) return fail("No se pudo leer el entreno de origen");

  type Blk = { id: string; orden: number; [k: string]: unknown };
  const fuerza = (fuerzaRes.data ?? []) as Blk[];
  if (fuerza.length) {
    const { data: ins, error } = await db
      .from("bloques_fuerza")
      .insert(fuerza.map((b) => ({ entreno_id: newId, orden: b.orden, nombre: b.nombre, nota_admin: b.nota_admin })))
      .select("id, orden");
    if (error || !ins) return fail("No se pudieron duplicar los bloques de fuerza");
    const byOrden = new Map(((ins ?? []) as Blk[]).map((r) => [r.orden, r.id]));
    const map = new Map(fuerza.map((b) => [b.id, byOrden.get(b.orden)]));
    const { data: ejs, error: eErr } = await db
      .from("ejercicios_fuerza")
      .select("bloque_id, orden, ejercicio_id, nombre_ejercicio, series_objetivo, reps_objetivo")
      .in("bloque_id", fuerza.map((b) => b.id));
    if (eErr) return fail("No se pudieron leer los ejercicios");
    const rows = ((ejs ?? []) as Array<Record<string, unknown> & { bloque_id: string }>)
      .map((e) => ({ ...e, bloque_id: map.get(e.bloque_id) }))
      .filter((e) => !!e.bloque_id);
    if (rows.length) {
      const { error: iErr } = await db.from("ejercicios_fuerza").insert(rows);
      if (iErr) return fail("No se pudieron duplicar los ejercicios");
    }
  }
  const cardio = (cardioRes.data ?? []) as Array<Record<string, unknown>>;
  if (cardio.length) {
    const { error } = await db.from("bloques_cardio").insert(cardio.map((b) => ({ ...b, entreno_id: newId })));
    if (error) return fail("No se pudieron duplicar los bloques de cardio");
  }
  const func = (funcRes.data ?? []) as Blk[];
  if (func.length) {
    const { data: ins, error } = await db
      .from("bloques_funcional")
      .insert(
        func.map((b) => ({
          entreno_id: newId,
          orden: b.orden,
          nombre: b.nombre,
          formato: b.formato,
          tiempo_minutos: b.tiempo_minutos,
          duracion_accion_seg: b.duracion_accion_seg,
          duracion_descanso_seg: b.duracion_descanso_seg,
          nota_admin: b.nota_admin,
        }))
      )
      .select("id, orden");
    if (error || !ins) return fail("No se pudieron duplicar los bloques funcionales");
    const byOrden = new Map(((ins ?? []) as Blk[]).map((r) => [r.orden, r.id]));
    const map = new Map(func.map((b) => [b.id, byOrden.get(b.orden)]));
    const { data: ejs, error: eErr } = await db
      .from("ejercicios_funcional")
      .select("bloque_id, tipo, orden, ejercicio_id, nombre_ejercicio, reps_objetivo, maquina, calorias_objetivo, metros_objetivo")
      .in("bloque_id", func.map((b) => b.id));
    if (eErr) return fail("No se pudieron leer los ejercicios funcionales");
    const rows = ((ejs ?? []) as Array<Record<string, unknown> & { bloque_id: string }>)
      .map((e) => ({ ...e, bloque_id: map.get(e.bloque_id) }))
      .filter((e) => !!e.bloque_id);
    if (rows.length) {
      const { error: iErr } = await db.from("ejercicios_funcional").insert(rows);
      if (iErr) return fail("No se pudieron duplicar los ejercicios funcionales");
    }
  }
  return { id: newId };
}
