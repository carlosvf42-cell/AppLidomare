import type { SupabaseClient } from "@supabase/supabase-js";
import type { SerieRow, SesionRow } from "@/lib/stats/training";

const PAGE = 1000;
const CHUNK = 200;

/**
 * Carga sesiones completadas y sus series completadas de UN usuario.
 * El filtro por user_id es explícito siempre (también bajo RLS: un
 * entrenador con políticas amplias no debe mezclar clientes).
 */
export async function loadTraining(
  db: SupabaseClient,
  userId: string,
  range: { desde?: string | null; hasta?: string | null } = {}
): Promise<{ sesiones: SesionRow[]; series: SerieRow[] }> {
  const sesiones: SesionRow[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = db
      .from("sesiones")
      .select("id, fecha, duracion_minutos, rpe, origen, user_id")
      .eq("user_id", userId)
      .eq("completada", true);
    if (range.desde) q = q.gte("fecha", range.desde);
    if (range.hasta) q = q.lte("fecha", range.hasta);
    const { data, error } = await q.order("fecha", { ascending: true }).order("id", { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw new Error("sesiones");
    const rows = (data ?? []) as Array<SesionRow & { user_id: string }>;
    for (const r of rows) if (r.user_id === userId) sesiones.push({ id: r.id, fecha: r.fecha, duracion_minutos: r.duracion_minutos, rpe: r.rpe, origen: r.origen ?? null });
    if (rows.length < PAGE) break;
  }

  const fechaBySes = new Map(sesiones.map((s) => [s.id, s.fecha]));
  const raw: Array<{ sesion_id: string; ejercicio_catalogo_id: string | null; numero_serie: number; peso: number | null; repeticiones: number | null }> = [];
  const ids = [...fechaBySes.keys()];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db
        .from("series_realizadas")
        .select("id, sesion_id, ejercicio_catalogo_id, numero_serie, peso, repeticiones, completada")
        .in("sesion_id", chunk)
        .eq("completada", true)
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error("series");
      const rows = (data ?? []) as typeof raw;
      raw.push(...rows.filter((r) => fechaBySes.has(r.sesion_id)));
      if (rows.length < PAGE) break;
    }
  }

  const catIds = [...new Set(raw.map((r) => r.ejercicio_catalogo_id).filter((x): x is string => !!x))];
  const cat = new Map<string, { nombre: string; grupo_muscular: string | null }>();
  for (let i = 0; i < catIds.length; i += CHUNK) {
    const { data, error } = await db.from("ejercicios").select("id, nombre, grupo_muscular").in("id", catIds.slice(i, i + CHUNK));
    if (error) throw new Error("ejercicios");
    for (const e of (data ?? []) as Array<{ id: string; nombre: string; grupo_muscular: string | null }>) cat.set(e.id, e);
  }

  const series: SerieRow[] = raw.map((r) => ({
    sesion_id: r.sesion_id,
    fecha: fechaBySes.get(r.sesion_id)!,
    ejercicio_id: r.ejercicio_catalogo_id,
    ejercicio_nombre: r.ejercicio_catalogo_id ? cat.get(r.ejercicio_catalogo_id)?.nombre ?? null : null,
    grupo_muscular: r.ejercicio_catalogo_id ? cat.get(r.ejercicio_catalogo_id)?.grupo_muscular ?? null : null,
    numero_serie: r.numero_serie,
    peso: r.peso,
    repeticiones: r.repeticiones,
  }));
  return { sesiones, series };
}

export function todayLocal(tz = "Europe/Madrid", now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isIsoDate(v: string): boolean {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export function parseRange(sp: URLSearchParams): { desde: string | null; hasta: string | null } | null {
  const desde = sp.get("desde");
  const hasta = sp.get("hasta");
  if ((desde && !isIsoDate(desde)) || (hasta && !isIsoDate(hasta))) return null;
  if (desde && hasta && desde > hasta) return null;
  return { desde, hasta };
}
