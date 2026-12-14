import type { SupabaseClient } from "@supabase/supabase-js";

export type ActiveSession = { sesion_id: string; entreno_id: string; desde: string };
export type SessionCandidate = { id: string; user_id: string; entreno_id: string | null; created_at: string; completada: boolean };
export type WorkoutState = { id: string; user_id: string; estado: string };
export const ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Heurística conservadora para el indicador automático; jamás modifica históricos.
 * Un entrenamiento antiguo sigue siendo recuperable de forma explícita. */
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
    if (!Number.isFinite(time) || time < now - ACTIVE_WINDOW_MS || time > now) continue;
    const workout = byWorkout.get(row.entreno_id);
    if (!workout || workout.user_id !== row.user_id || workout.estado !== "programado") continue;
    if (completedWorkout.has(row.user_id + ":" + row.entreno_id)) continue;
    if ((latestSaved.get(row.user_id) ?? -Infinity) >= time) continue;
    result.set(row.user_id, { sesion_id: row.id, entreno_id: row.entreno_id, desde: row.created_at });
  }
  return result;
}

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
