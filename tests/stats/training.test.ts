import { describe, expect, it } from "vitest";
import {
  comparePeriods,
  epley,
  exerciseHistory,
  loadEvolution,
  monthlySummary,
  muscleDistribution,
  personalRecords,
  summarize,
  weekStart,
  weeklyStats,
  type SerieRow,
  type SesionRow,
} from "@/lib/stats/training";

const ses = (id: string, fecha: string, extra: Partial<SesionRow> = {}): SesionRow => ({ id, fecha, duracion_minutos: null, rpe: null, ...extra });
const ser = (sesion_id: string, fecha: string, ej: string | null, n: number, peso: number | null, reps: number | null, grupo: string | null = "Pecho"): SerieRow => ({
  sesion_id,
  fecha,
  ejercicio_id: ej,
  ejercicio_nombre: ej ? `Ej ${ej}` : null,
  grupo_muscular: grupo,
  numero_serie: n,
  peso,
  repeticiones: reps,
});

const SESIONES = [ses("s1", "2026-11-02", { duracion_minutos: 60, rpe: 7 }), ses("s2", "2026-11-09", { duracion_minutos: 50, rpe: 8 }), ses("s3", "2026-12-07")];
const SERIES = [
  ser("s1", "2026-11-02", "press", 1, 60, 8),
  ser("s1", "2026-11-02", "press", 2, 60, 8),
  ser("s1", "2026-11-02", "sentadilla", 1, 100, 5, "Pierna"),
  ser("s2", "2026-11-09", "press", 1, 65, 5),
  ser("s2", "2026-11-09", "press", 2, 65, 6),
  ser("s2", "2026-11-09", "dominadas", 1, null, 10, "Espalda"),
  ser("s3", "2026-12-07", "press", 1, 65, 6),
  ser("s3", "2026-12-07", null, 1, 20, 10, null),
];

describe("estadísticas", () => {
  it("1RM estimado: Epley solo 1–12 reps, nunca con datos ausentes", () => {
    expect(epley(100, 1)).toBe(100);
    expect(epley(100, 5)).toBe(116.7);
    expect(epley(100, 15)).toBeNull();
    expect(epley(0, 5)).toBeNull();
  });

  it("PR por ejercicio: más peso, desempata por reps y luego la fecha más antigua; e1RM marcado como estimación", () => {
    const prs = personalRecords(SERIES);
    const press = prs.find((p) => p.ejercicio_id === "press")!;
    expect(press.mejor_peso).toEqual({ peso: 65, reps: 6, fecha: "2026-11-09" });
    expect(press.rm_estimado).toEqual({ valor: 78, estimado: true, formula: "Epley", desde: { peso: 65, reps: 6, fecha: "2026-11-09" } });
    expect(press.series_totales).toBe(5);
    const dom = prs.find((p) => p.ejercicio_id === "dominadas")!;
    expect(dom.mejor_peso).toBeNull(); // sin peso no hay PR de carga inventado
    expect(prs.some((p) => p.ejercicio_id === null)).toBe(false);
  });

  it("series semanales por músculo, volumen solo con peso×reps y frecuencia", () => {
    expect(weekStart("2026-11-08")).toBe("2026-11-02"); // domingo → lunes anterior
    const w = weeklyStats(SESIONES, SERIES);
    expect(w.map((x) => x.semana)).toEqual(["2026-11-02", "2026-11-09", "2026-12-07"]);
    expect(w[0]).toMatchObject({ sesiones: 1, series: 3, volumen: 60 * 8 * 2 + 500, series_por_grupo: { Pecho: 2, Pierna: 1 } });
    expect(w[1].volumen).toBe(65 * 5 + 65 * 6); // dominadas sin peso no suman
    expect(w[1].series_por_grupo).toEqual({ Pecho: 2, Espalda: 1 });
  });

  it("evolución de cargas por sesión", () => {
    const ev = loadEvolution(SERIES, "press");
    expect(ev.map((p) => [p.fecha, p.top_peso, p.top_reps, p.series])).toEqual([
      ["2026-11-02", 60, 8, 2],
      ["2026-11-09", 65, 6, 2],
      ["2026-12-07", 65, 6, 1],
    ]);
  });

  it("resumen mensual con PRs batidos (el primer registro no cuenta como PR)", () => {
    const m = monthlySummary(SESIONES, SERIES);
    expect(m.map((x) => x.mes)).toEqual(["2026-12", "2026-11"]);
    const nov = m[1];
    expect(nov).toMatchObject({ sesiones: 2, series: 6, duracion_media: 55, rpe_medio: 7.5, prs: 2 }); // 65×5 y luego 65×6
    expect(m[0]).toMatchObject({ duracion_media: null, rpe_medio: null, prs: 0 });
  });

  it("distribución muscular", () => {
    const d = muscleDistribution(SERIES);
    expect(d[0]).toEqual({ grupo: "Pecho", series: 5, pct: 62.5 });
    expect(muscleDistribution([])).toEqual([]);
  });

  it("comparativa con periodo anterior; null si no hay periodo anterior", () => {
    const c = comparePeriods(SESIONES, SERIES, "2026-12-10", 28);
    expect(c.actual).toMatchObject({ desde: "2026-11-13", hasta: "2026-12-10", sesiones: 1, series: 2 });
    expect(c.anterior).toMatchObject({ desde: "2026-10-16", hasta: "2026-11-12", sesiones: 2, series: 6 });
    expect(c.delta_series_pct).toBe(-66.7);
    expect(comparePeriods([], [], "2026-12-10").delta_volumen_pct).toBeNull();
  });

  it("historial para la sesión en vivo: última sesión real (excluyendo la actual) y PR con fecha y reps", () => {
    const h = exerciseHistory(SERIES, ["press", "nuevo"], "s3");
    expect(h.press.ultima).toEqual({ fecha: "2026-11-09", sesion_id: "s2", series: [{ serie: 1, peso: 65, reps: 5 }, { serie: 2, peso: 65, reps: 6 }] });
    expect(h.press.record).toEqual({ peso: 65, reps: 6, fecha: "2026-11-09" });
    expect(h.nuevo).toEqual({ ultima: null, record: null });
  });

  it("sin datos no inventa nada", () => {
    const s = summarize([], [], { hoy: "2026-12-10" });
    expect(s.totales).toEqual({ sesiones: 0, series: 0, volumen: 0 });
    expect(s.prs).toEqual([]);
    expect(s.semanas).toEqual([]);
    expect(s.meses).toEqual([]);
    expect(s.peso_corporal).toBeNull();
  });
});
