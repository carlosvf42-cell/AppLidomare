/**
 * Estadísticas de entrenamiento, puras y deterministas.
 *
 * Reglas para no inventar datos:
 * - Solo series completadas de sesiones completadas (lo filtra quien carga).
 * - Volumen = Σ peso × reps solo cuando AMBOS existen; una serie sin peso
 *   cuenta como serie pero no suma volumen.
 * - PR = serie real con más peso (desempate: más reps, luego la más antigua).
 * - 1RM estimado (Epley) solo para 1–12 reps; siempre marcado `estimado`.
 * - Sin datos → null / listas vacías (nunca ceros "rellenados").
 * Fechas en formato YYYY-MM-DD (fecha local de la sesión); semanas ISO con
 * lunes como inicio, calculadas sobre la fecha sin zona horaria.
 */

export type SesionRow = {
  id: string;
  fecha: string;
  duracion_minutos: number | null;
  rpe: number | null;
  origen?: string | null;
  nombre?: string | null;
};

export type SerieRow = {
  sesion_id: string;
  fecha: string;
  ejercicio_id: string | null;
  ejercicio_nombre: string | null;
  grupo_muscular: string | null;
  numero_serie: number;
  peso: number | null;
  repeticiones: number | null;
};

export type SerieRef = { peso: number; reps: number; fecha: string };

export type ExercisePR = {
  ejercicio_id: string;
  nombre: string;
  grupo_muscular: string | null;
  mejor_peso: SerieRef | null;
  /** Estimación (fórmula de Epley) a partir de la mejor serie de 1–12 reps. */
  rm_estimado: { valor: number; estimado: true; formula: "Epley"; desde: SerieRef } | null;
  series_totales: number;
  ultima_fecha: string;
};

export type LoadPoint = { fecha: string; sesion_id: string; top_peso: number | null; top_reps: number | null; rm_estimado: number | null; volumen: number; series: number };

export type WeekStat = {
  semana: string; // lunes YYYY-MM-DD
  sesiones: number;
  series: number;
  volumen: number;
  series_por_grupo: Record<string, number>;
};

export type MonthStat = {
  mes: string; // YYYY-MM
  sesiones: number;
  series: number;
  volumen: number;
  duracion_media: number | null;
  rpe_medio: number | null;
  prs: number;
};

export type PeriodCompare = {
  actual: { desde: string; hasta: string; sesiones: number; series: number; volumen: number };
  anterior: { desde: string; hasta: string; sesiones: number; series: number; volumen: number };
  /** Variación relativa; null si el periodo anterior no tiene datos. */
  delta_volumen_pct: number | null;
  delta_series_pct: number | null;
};

const round1 = (n: number) => Math.round(n * 10) / 10;

export function epley(peso: number, reps: number): number | null {
  if (!(peso > 0) || !Number.isInteger(reps) || reps < 1 || reps > 12) return null;
  if (reps === 1) return round1(peso);
  return round1(peso * (1 + reps / 30));
}

export function serieVolume(s: Pick<SerieRow, "peso" | "repeticiones">): number {
  return s.peso != null && s.repeticiones != null && s.peso > 0 && s.repeticiones > 0 ? s.peso * s.repeticiones : 0;
}

function dateUTC(d: string): Date {
  const [y, m, dd] = d.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd));
}
function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function weekStart(fecha: string): string {
  const d = dateUTC(fecha);
  const dow = (d.getUTCDay() + 6) % 7; // lunes = 0
  d.setUTCDate(d.getUTCDate() - dow);
  return fmt(d);
}
export function addDays(fecha: string, n: number): string {
  const d = dateUTC(fecha);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}

function better(a: SerieRef, b: SerieRef | null): boolean {
  if (!b) return true;
  if (a.peso !== b.peso) return a.peso > b.peso;
  if (a.reps !== b.reps) return a.reps > b.reps;
  return a.fecha < b.fecha; // a igualdad, el primero en lograrlo
}

export function personalRecords(series: SerieRow[]): ExercisePR[] {
  const by = new Map<string, ExercisePR & { _rmRef: SerieRef | null; _rm: number | null }>();
  for (const s of series) {
    if (!s.ejercicio_id) continue;
    let e = by.get(s.ejercicio_id);
    if (!e) {
      e = {
        ejercicio_id: s.ejercicio_id,
        nombre: s.ejercicio_nombre ?? "Ejercicio",
        grupo_muscular: s.grupo_muscular,
        mejor_peso: null,
        rm_estimado: null,
        series_totales: 0,
        ultima_fecha: s.fecha,
        _rmRef: null,
        _rm: null,
      };
      by.set(s.ejercicio_id, e);
    }
    e.series_totales++;
    if (s.fecha > e.ultima_fecha) e.ultima_fecha = s.fecha;
    if (s.peso != null && s.peso > 0 && s.repeticiones != null && s.repeticiones > 0) {
      const ref = { peso: s.peso, reps: s.repeticiones, fecha: s.fecha };
      if (better(ref, e.mejor_peso)) e.mejor_peso = ref;
      const rm = epley(s.peso, s.repeticiones);
      if (rm != null && (e._rm == null || rm > e._rm || (rm === e._rm && s.fecha < (e._rmRef?.fecha ?? "9")))) {
        e._rm = rm;
        e._rmRef = ref;
      }
    }
  }
  return [...by.values()]
    .map(({ _rm, _rmRef, ...e }) => ({
      ...e,
      rm_estimado: _rm != null && _rmRef ? { valor: _rm, estimado: true as const, formula: "Epley" as const, desde: _rmRef } : null,
    }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/** Evolución de cargas de un ejercicio: una entrada por sesión. */
export function loadEvolution(series: SerieRow[], ejercicioId: string): LoadPoint[] {
  const bySes = new Map<string, LoadPoint>();
  for (const s of series) {
    if (s.ejercicio_id !== ejercicioId) continue;
    let p = bySes.get(s.sesion_id);
    if (!p) {
      p = { fecha: s.fecha, sesion_id: s.sesion_id, top_peso: null, top_reps: null, rm_estimado: null, volumen: 0, series: 0 };
      bySes.set(s.sesion_id, p);
    }
    p.series++;
    p.volumen += serieVolume(s);
    if (s.peso != null && s.peso > 0 && s.repeticiones != null && s.repeticiones > 0) {
      if (p.top_peso == null || s.peso > p.top_peso || (s.peso === p.top_peso && s.repeticiones > (p.top_reps ?? 0))) {
        p.top_peso = s.peso;
        p.top_reps = s.repeticiones;
      }
      const rm = epley(s.peso, s.repeticiones);
      if (rm != null && (p.rm_estimado == null || rm > p.rm_estimado)) p.rm_estimado = rm;
    }
  }
  return [...bySes.values()].map((p) => ({ ...p, volumen: round1(p.volumen) })).sort((a, b) => a.fecha.localeCompare(b.fecha) || a.sesion_id.localeCompare(b.sesion_id));
}

export function weeklyStats(sesiones: SesionRow[], series: SerieRow[]): WeekStat[] {
  const weeks = new Map<string, WeekStat>();
  const get = (w: string) => {
    let x = weeks.get(w);
    if (!x) {
      x = { semana: w, sesiones: 0, series: 0, volumen: 0, series_por_grupo: {} };
      weeks.set(w, x);
    }
    return x;
  };
  for (const s of sesiones) get(weekStart(s.fecha)).sesiones++;
  for (const s of series) {
    const w = get(weekStart(s.fecha));
    w.series++;
    w.volumen += serieVolume(s);
    const g = s.grupo_muscular ?? "Sin grupo";
    w.series_por_grupo[g] = (w.series_por_grupo[g] ?? 0) + 1;
  }
  return [...weeks.values()].map((w) => ({ ...w, volumen: round1(w.volumen) })).sort((a, b) => a.semana.localeCompare(b.semana));
}

export function muscleDistribution(series: SerieRow[]): Array<{ grupo: string; series: number; pct: number }> {
  const c = new Map<string, number>();
  for (const s of series) {
    const g = s.grupo_muscular ?? "Sin grupo";
    c.set(g, (c.get(g) ?? 0) + 1);
  }
  const total = series.length;
  if (total === 0) return [];
  return [...c.entries()]
    .map(([grupo, n]) => ({ grupo, series: n, pct: round1((n / total) * 100) }))
    .sort((a, b) => b.series - a.series || a.grupo.localeCompare(b.grupo, "es"));
}

/** PRs (por peso) conseguidos por primera vez en cada fecha, en orden. */
export function prEvents(series: SerieRow[]): Array<{ fecha: string; ejercicio_id: string; peso: number; reps: number }> {
  const sorted = [...series].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.numero_serie - b.numero_serie);
  const best = new Map<string, SerieRef>();
  const out: Array<{ fecha: string; ejercicio_id: string; peso: number; reps: number }> = [];
  for (const s of sorted) {
    if (!s.ejercicio_id || s.peso == null || s.peso <= 0 || s.repeticiones == null || s.repeticiones <= 0) continue;
    const ref = { peso: s.peso, reps: s.repeticiones, fecha: s.fecha };
    const prev = best.get(s.ejercicio_id) ?? null;
    if (!prev || ref.peso > prev.peso || (ref.peso === prev.peso && ref.reps > prev.reps)) {
      // La primera vez que se entrena un ejercicio no cuenta como "PR batido".
      if (prev) out.push({ fecha: s.fecha, ejercicio_id: s.ejercicio_id, peso: ref.peso, reps: ref.reps });
      best.set(s.ejercicio_id, ref);
    }
  }
  return out;
}

export function monthlySummary(sesiones: SesionRow[], series: SerieRow[]): MonthStat[] {
  const months = new Map<string, MonthStat & { _dur: number[]; _rpe: number[] }>();
  const get = (m: string) => {
    let x = months.get(m);
    if (!x) {
      x = { mes: m, sesiones: 0, series: 0, volumen: 0, duracion_media: null, rpe_medio: null, prs: 0, _dur: [], _rpe: [] };
      months.set(m, x);
    }
    return x;
  };
  for (const s of sesiones) {
    const m = get(s.fecha.slice(0, 7));
    m.sesiones++;
    if (s.duracion_minutos != null && s.duracion_minutos > 0) m._dur.push(s.duracion_minutos);
    if (s.rpe != null) m._rpe.push(s.rpe);
  }
  for (const s of series) {
    const m = get(s.fecha.slice(0, 7));
    m.series++;
    m.volumen += serieVolume(s);
  }
  for (const e of prEvents(series)) get(e.fecha.slice(0, 7)).prs++;
  const avg = (a: number[]) => (a.length ? round1(a.reduce((x, y) => x + y, 0) / a.length) : null);
  return [...months.values()]
    .map(({ _dur, _rpe, ...m }) => ({ ...m, volumen: round1(m.volumen), duracion_media: avg(_dur), rpe_medio: avg(_rpe) }))
    .sort((a, b) => b.mes.localeCompare(a.mes));
}

function totals(sesiones: SesionRow[], series: SerieRow[], desde: string, hasta: string) {
  const ses = sesiones.filter((s) => s.fecha >= desde && s.fecha <= hasta);
  const ser = series.filter((s) => s.fecha >= desde && s.fecha <= hasta);
  return { desde, hasta, sesiones: ses.length, series: ser.length, volumen: round1(ser.reduce((a, s) => a + serieVolume(s), 0)) };
}

/** Compara los `dias` que terminan en `hoy` con los `dias` anteriores. */
export function comparePeriods(sesiones: SesionRow[], series: SerieRow[], hoy: string, dias = 28): PeriodCompare {
  const actual = totals(sesiones, series, addDays(hoy, -(dias - 1)), hoy);
  const anterior = totals(sesiones, series, addDays(hoy, -(2 * dias - 1)), addDays(hoy, -dias));
  const pct = (a: number, b: number) => (b > 0 ? round1(((a - b) / b) * 100) : null);
  return {
    actual,
    anterior,
    delta_volumen_pct: anterior.sesiones > 0 ? pct(actual.volumen, anterior.volumen) : null,
    delta_series_pct: anterior.sesiones > 0 ? pct(actual.series, anterior.series) : null,
  };
}

export type ExerciseHistory = {
  ultima: { fecha: string; sesion_id: string; series: Array<{ serie: number; peso: number | null; reps: number | null }> } | null;
  record: SerieRef | null;
};

/** Para la sesión en vivo: última sesión real y PR histórico por ejercicio. */
export function exerciseHistory(series: SerieRow[], ejercicioIds: string[], excluirSesionId?: string | null): Record<string, ExerciseHistory> {
  const out: Record<string, ExerciseHistory> = {};
  for (const id of ejercicioIds) {
    const rows = series.filter((s) => s.ejercicio_id === id && s.sesion_id !== excluirSesionId);
    let ultima: ExerciseHistory["ultima"] = null;
    if (rows.length) {
      const last = rows.reduce((a, b) => (b.fecha > a.fecha || (b.fecha === a.fecha && b.sesion_id > a.sesion_id) ? b : a));
      ultima = {
        fecha: last.fecha,
        sesion_id: last.sesion_id,
        series: rows
          .filter((r) => r.sesion_id === last.sesion_id)
          .sort((a, b) => a.numero_serie - b.numero_serie)
          .map((r) => ({ serie: r.numero_serie, peso: r.peso, reps: r.repeticiones })),
      };
    }
    let record: SerieRef | null = null;
    for (const r of rows) {
      if (r.peso == null || r.peso <= 0 || r.repeticiones == null || r.repeticiones <= 0) continue;
      const ref = { peso: r.peso, reps: r.repeticiones, fecha: r.fecha };
      if (better(ref, record)) record = ref;
    }
    out[id] = { ultima, record };
  }
  return out;
}

export type TrainingSummary = {
  rango: { desde: string | null; hasta: string | null };
  totales: { sesiones: number; series: number; volumen: number };
  prs: ExercisePR[];
  semanas: WeekStat[];
  meses: MonthStat[];
  distribucion: ReturnType<typeof muscleDistribution>;
  comparativa: PeriodCompare;
  peso_corporal: number | null;
};

export function summarize(sesiones: SesionRow[], series: SerieRow[], opts: { hoy: string; pesoCorporal?: number | null; desde?: string | null; hasta?: string | null }): TrainingSummary {
  return {
    rango: { desde: opts.desde ?? null, hasta: opts.hasta ?? null },
    totales: { sesiones: sesiones.length, series: series.length, volumen: round1(series.reduce((a, s) => a + serieVolume(s), 0)) },
    prs: personalRecords(series),
    semanas: weeklyStats(sesiones, series),
    meses: monthlySummary(sesiones, series),
    distribucion: muscleDistribution(series),
    comparativa: comparePeriods(sesiones, series, opts.hoy),
    peso_corporal: opts.pesoCorporal ?? null,
  };
}
