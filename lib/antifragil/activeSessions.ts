import type { SupabaseClient } from "@supabase/supabase-js";

export type ActiveSession = { sesion_id: string; entreno_id: string; desde: string };
export type SessionCandidate = { id: string; user_id: string; entreno_id: string | null; created_at: string; completada: boolean };
export type WorkoutState = { id: string; user_id: string; estado: string };
/**
 * Ventana de una sesión "en curso". Coincide con la caducidad del borrador
 * local (lib/liveDraft.ts, MAX_AGE_MS): pasado ese tiempo no queda nada que
 * recuperar en el dispositivo.
 */
export const ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Tolerancia de reloj entre la base de datos y el servidor. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Qué sesiones iniciadas y sin guardar cuentan como "en curso".
 *
 * Origen del falso «Reanudar»: cada inicio en vivo crea una fila
 * `sesiones` (completada=false) y, si el entreno se abandona o (antes de
 * sept. 2026) se reiniciaba, esa fila se quedaba pendiente para siempre. El
 * indicador de 2.0 las trataba todas como activas. Aquí solo cuenta una
 * pendiente reciente, de un entreno programado del propio cliente, sin
 * una sesión guardada posterior. Es solo lectura: no modifica ni borra
 * ninguna fila (las huérfanas antiguas no tienen series y no aparecen en
 * historial ni estadísticas, que leen solo sesiones completadas).
 */
export function selectActiveSessions(rows: SessionCandidate[], workouts: WorkoutState[], now = Date.now()): Map<string, ActiveSession> {
  const result = new Map<string, ActiveSession>();
  const byWorkout = new Map(workouts.map(w => [w.id, w]));
  const completedWorkout = new Set(rows.filter(r => r.completada && r.entreno_id).map(r => r.user_id + ":" + r.entreno_id));
  const latestSaved = new Map<string, number>();
  for (const r of rows) {
    const time = Date.parse(r.created_at);
    if (r.completada && Number.isFinite(time)) latestSaved.set(r.user_id, Math.max(time, latestSaved.get(r.user_id) ?? -Infinity));
  }
  for (const row of [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id))) {
    if (row.completada || !row.entreno_id || result.has(row.user_id)) continue;
    const time = Date.parse(row.created_at);
    if (!Number.isFinite(time) || time < now - ACTIVE_WINDOW_MS || time > now + CLOCK_SKEW_MS) continue;
    const workout = byWorkout.get(row.entreno_id);
    if (!workout || workout.user_id !== row.user_id || workout.estado !== "programado") continue;
    if (completedWorkout.has(row.user_id + ":" + row.entreno_id)) continue;
    if ((latestSaved.get(row.user_id) ?? -Infinity) >= time) continue;
    result.set(row.user_id, { sesion_id: row.id, entreno_id: row.entreno_id, desde: row.created_at });
  }
  return result;
}

/** Lanza si la consulta falla; los llamantes deciden cómo degradar. */
export async function getActiveTrainerSessions(db: SupabaseClient, userIds: string[], now = Date.now()) {
  if (!userIds.length) return new Map<string, ActiveSession>();
  const rows: SessionCandidate[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = await db.from("sesiones").select("id, user_id, entreno_id, created_at, completada")
      .in("user_id", userIds).eq("origen", "admin")
      .gte("created_at", new Date(now - ACTIVE_WINDOW_MS).toISOString())
      .order("id").range(offset, offset + 499);
    if (page.error) throw new Error("No se pudo verificar el estado de las sesiones");
    const batch = (page.data ?? []) as SessionCandidate[];
    rows.push(...batch);
    if (batch.length < 500) break;
  }
  const ids = [...new Set(rows.filter(r => !r.completada && r.entreno_id).map(r => r.entreno_id!))];
  if (!ids.length) return new Map<string, ActiveSession>();
  const workouts: WorkoutState[] = [];
  for (let offset = 0; offset < ids.length; offset += 200) {
    const res = await db.from("entrenos_antifragil").select("id, user_id, estado").in("id", ids.slice(offset, offset + 200));
    if (res.error) throw new Error("No se pudo verificar el estado de los entrenamientos");
    workouts.push(...((res.data ?? []) as WorkoutState[]));
  }
  return selectActiveSessions(rows, workouts, now);
}

/** Igual que getActiveTrainerSessions, pero si falla no rompe la pantalla: sin indicador. */
export async function getActiveTrainerSessionsSafe(db: SupabaseClient, userIds: string[], now = Date.now()) {
  try {
    return await getActiveTrainerSessions(db, userIds, now);
  } catch (e) {
    console.error("[sesiones activas] no se pudo calcular", e instanceof Error ? e.message : e);
    return new Map<string, ActiveSession>();
  }
}
