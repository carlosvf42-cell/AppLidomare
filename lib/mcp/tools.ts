import { addDays, comparePeriods, loadEvolution, monthlySummary, muscleDistribution, personalRecords, weekStart, weeklyStats, type SerieRow, type SesionRow } from "@/lib/stats/training";
import { isIsoDate } from "@/lib/stats/load";
import type { McpData, Rango } from "./data";

/**
 * Herramientas del MCP: SOLO LECTURA de los entrenamientos del usuario del
 * token. Ninguna acepta user_id, email ni identificadores de otra persona
 * (`additionalProperties: false` y validación estricta). No devuelven
 * comentarios de sesión, notas del entrenador ni datos de salud.
 */

type Prop =
  | { type: "string"; description: string; maxLength?: number; enum?: string[]; format?: "date" | "uuid" }
  | { type: "integer"; description: string; minimum: number; maximum: number };

type InputSchema = { type: "object"; properties: Record<string, Prop>; required?: string[]; additionalProperties: false };

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: InputSchema;
  annotations: { title: string; readOnlyHint: true; destructiveHint: false; idempotentHint: true; openWorldHint: false };
};

const desde: Prop = { type: "string", format: "date", description: "Fecha inicial incluida (YYYY-MM-DD). Opcional." };
const hasta: Prop = { type: "string", format: "date", description: "Fecha final incluida (YYYY-MM-DD). Opcional." };
const ejercicio: Prop = { type: "string", maxLength: 100, description: "Nombre (o parte del nombre) del ejercicio, p. ej. «press banca», o su id de buscar_ejercicios." };

const def = (name: string, title: string, description: string, properties: Record<string, Prop>, required?: string[]): ToolDef => ({
  name,
  title,
  description,
  inputSchema: { type: "object", properties, ...(required ? { required } : {}), additionalProperties: false },
  annotations: { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
});

export const TOOLS: ToolDef[] = [
  def(
    "resumen_entrenamiento",
    "Resumen de mis entrenamientos",
    "Resumen del usuario en un periodo (por defecto, últimos 90 días): sesiones, frecuencia semanal, series, volumen, último entrenamiento, récords nuevos y distribución por grupo muscular (incluidos los menos trabajados). Punto de partida recomendado.",
    { desde, hasta }
  ),
  def(
    "listar_sesiones",
    "Mis sesiones",
    "Sesiones completadas, de la más reciente a la más antigua, con ejercicios, series, peso y repeticiones de fuerza. Para cardio y funcional, usa detalle_sesion.",
    { desde, hasta, limite: { type: "integer", minimum: 1, maximum: 50, description: "Máximo de sesiones (por defecto 10)." } }
  ),
  def(
    "detalle_sesion",
    "Detalle de una sesión",
    "Detalle completo de UNA sesión: fuerza (series, peso, repeticiones), cardio y funcional. Sin argumentos devuelve la última sesión.",
    {
      sesion_id: { type: "string", format: "uuid", description: "id de la sesión (de listar_sesiones). Opcional." },
      fecha: { type: "string", format: "date", description: "Fecha de la sesión (YYYY-MM-DD). Opcional." },
    }
  ),
  def(
    "records_personales",
    "Mis récords",
    "Récord por ejercicio (mejor peso con sus repeticiones y fecha) y 1RM ESTIMADO con la fórmula de Epley (no medido).",
    { ejercicio, desde, hasta }
  ),
  def(
    "progreso_ejercicio",
    "Progreso de un ejercicio",
    "Evolución de un ejercicio sesión a sesión (carga máxima, repeticiones, series, volumen, 1RM estimado) y la mejora entre la primera y la última sesión del periodo.",
    { ejercicio, desde, hasta },
    ["ejercicio"]
  ),
  def(
    "volumen",
    "Mi volumen",
    "Volumen (peso × repeticiones), series y sesiones por semana o por mes, con series por grupo muscular de cada periodo (p. ej. series de pecho esta semana).",
    { desde, hasta, agrupar: { type: "string", enum: ["semana", "mes"], description: "Agrupación (por defecto semana)." } }
  ),
  def(
    "comparar_periodos",
    "Comparar periodos",
    "Compara dos periodos: los últimos N días frente a los N anteriores (por defecto 28), o dos rangos de fechas explícitos. Sesiones, series, volumen y variación.",
    {
      dias: { type: "integer", minimum: 7, maximum: 365, description: "Tamaño de cada periodo en días (si no se dan fechas)." },
      desde_a: { type: "string", format: "date", description: "Inicio del periodo A." },
      hasta_a: { type: "string", format: "date", description: "Fin del periodo A." },
      desde_b: { type: "string", format: "date", description: "Inicio del periodo B." },
      hasta_b: { type: "string", format: "date", description: "Fin del periodo B." },
    }
  ),
  def(
    "buscar_ejercicios",
    "Mis ejercicios",
    "Ejercicios que el usuario ha entrenado, con grupo muscular, número de series y última fecha.",
    { texto: { type: "string", maxLength: 100, description: "Filtro por nombre. Opcional." } }
  ),
];

export class ToolInputError extends Error {}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateArgs(d: ToolDef, raw: unknown): Record<string, string | number> {
  const args = raw ?? {};
  if (typeof args !== "object" || Array.isArray(args)) throw new ToolInputError("Los argumentos deben ser un objeto");
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    const p = d.inputSchema.properties[k];
    if (!p) throw new ToolInputError(`Parámetro no admitido: ${k}`);
    if (v === null || v === undefined) continue;
    if (p.type === "integer") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < p.minimum || v > p.maximum) throw new ToolInputError(`${k}: entero entre ${p.minimum} y ${p.maximum}`);
      out[k] = v;
    } else {
      if (typeof v !== "string") throw new ToolInputError(`${k}: debe ser texto`);
      if (p.maxLength && v.length > p.maxLength) throw new ToolInputError(`${k}: demasiado largo`);
      if (p.enum && !p.enum.includes(v)) throw new ToolInputError(`${k}: valor no admitido`);
      if (p.format === "date" && !isIsoDate(v)) throw new ToolInputError(`${k}: fecha YYYY-MM-DD no válida`);
      if (p.format === "uuid" && !UUID_RE.test(v)) throw new ToolInputError(`${k}: id no válido`);
      out[k] = v;
    }
  }
  for (const r of d.inputSchema.required ?? []) if (!(r in out)) throw new ToolInputError(`Falta el parámetro ${r}`);
  for (const [a, b] of [["desde", "hasta"], ["desde_a", "hasta_a"], ["desde_b", "hasta_b"]]) {
    if (typeof out[a] === "string" && typeof out[b] === "string" && out[a] > out[b]) throw new ToolInputError(`${a} no puede ser posterior a ${b}`);
  }
  return out;
}

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const round1 = (n: number) => Math.round(n * 10) / 10;
const vol = (series: SerieRow[]) => round1(series.reduce((a, s) => a + (s.peso != null && s.repeticiones != null ? s.peso * s.repeticiones : 0), 0));

function ejerciciosDe(series: SerieRow[]) {
  const m = new Map<string, { id: string; nombre: string; grupo_muscular: string | null; series: number; ultima_fecha: string }>();
  for (const s of series) {
    if (!s.ejercicio_id) continue;
    const e = m.get(s.ejercicio_id) ?? { id: s.ejercicio_id, nombre: s.ejercicio_nombre ?? "Ejercicio", grupo_muscular: s.grupo_muscular, series: 0, ultima_fecha: s.fecha };
    e.series++;
    if (s.fecha > e.ultima_fecha) e.ultima_fecha = s.fecha;
    m.set(s.ejercicio_id, e);
  }
  return [...m.values()].sort((a, b) => b.series - a.series || a.nombre.localeCompare(b.nombre, "es"));
}

function resolverEjercicio(series: SerieRow[], q: string) {
  const todos = ejerciciosDe(series);
  if (UUID_RE.test(q)) return todos.filter((e) => e.id.toLowerCase() === q.toLowerCase());
  const n = norm(q);
  const exactos = todos.filter((e) => norm(e.nombre) === n);
  if (exactos.length) return exactos;
  const contiene = todos.filter((e) => norm(e.nombre).includes(n));
  if (contiene.length) return contiene;
  // Todas las palabras, en cualquier orden («banca press» → «Press banca»).
  const palabras = n.split(/\s+/).filter(Boolean);
  return todos.filter((e) => palabras.every((p) => norm(e.nombre).includes(p)));
}

function sesionesConSeries(sesiones: SesionRow[], series: SerieRow[], limite: number) {
  return [...sesiones]
    .sort((x, y) => y.fecha.localeCompare(x.fecha) || y.id.localeCompare(x.id))
    .slice(0, limite)
    .map((s) => {
      const porEj = new Map<string, { ejercicio: string; series: Array<{ serie: number; peso: number | null; reps: number | null }> }>();
      for (const r of series.filter((x) => x.sesion_id === s.id)) {
        const k = r.ejercicio_id ?? r.ejercicio_nombre ?? "?";
        const e = porEj.get(k) ?? { ejercicio: r.ejercicio_nombre ?? "Ejercicio", series: [] };
        e.series.push({ serie: r.numero_serie, peso: r.peso, reps: r.repeticiones });
        porEj.set(k, e);
      }
      return { sesion_id: s.id, fecha: s.fecha, nombre: s.nombre ?? null, duracion_minutos: s.duracion_minutos, rpe: s.rpe, ejercicios_fuerza: [...porEj.values()] };
    });
}

export type ToolResult = { structured: Record<string, unknown> };
const NOTA_1RM = "rm_estimado es una ESTIMACIÓN (fórmula de Epley, series de 1–12 repeticiones), no un 1RM medido.";

export async function runTool(name: string, rawArgs: unknown, data: McpData): Promise<ToolResult> {
  const d = TOOLS.find((t) => t.name === name);
  if (!d) throw new ToolInputError(`Herramienta desconocida: ${name}`);
  const a = validateArgs(d, rawArgs);
  const hoy = data.hoy();
  const rango: Rango = { desde: (a.desde as string) ?? null, hasta: (a.hasta as string) ?? null };
  const out = (x: Record<string, unknown>): ToolResult => ({ structured: { fecha_hoy: hoy, semana_actual_desde: weekStart(hoy), ...x } });

  switch (name) {
    case "resumen_entrenamiento": {
      const r = { desde: rango.desde ?? addDays(hoy, -89), hasta: rango.hasta ?? hoy };
      const [{ sesiones, series }, todo] = await Promise.all([data.entrenos(r), data.entrenos({ desde: null, hasta: null })]);
      const dias = Math.max(1, Math.round((Date.parse(r.hasta) - Date.parse(r.desde)) / 86_400_000) + 1);
      const ultima = [...todo.sesiones].sort((x, y) => y.fecha.localeCompare(x.fecha))[0] ?? null;
      const prsPeriodo = personalRecords(todo.series).filter((p) => p.mejor_peso && p.mejor_peso.fecha >= r.desde && p.mejor_peso.fecha <= r.hasta);
      const dist = muscleDistribution(series);
      return out({
        rango: r,
        sesiones: sesiones.length,
        frecuencia_semanal_media: round1((sesiones.length / dias) * 7),
        series: series.length,
        volumen_kg: vol(series),
        duracion_media_minutos: sesiones.filter((s) => s.duracion_minutos).length ? round1(sesiones.reduce((x, s) => x + (s.duracion_minutos ?? 0), 0) / sesiones.filter((s) => s.duracion_minutos).length) : null,
        ultimo_entrenamiento: ultima ? { sesion_id: ultima.id, fecha: ultima.fecha, nombre: ultima.nombre ?? null } : null,
        records_vigentes_conseguidos_en_el_periodo: prsPeriodo.map((p) => ({ ejercicio: p.nombre, peso: p.mejor_peso!.peso, reps: p.mejor_peso!.reps, fecha: p.mejor_peso!.fecha })),
        distribucion_muscular: dist,
        grupos_menos_trabajados: [...dist].sort((x, y) => x.series - y.series || x.grupo.localeCompare(y.grupo, "es")).slice(0, 3),
        nota: "Solo sesiones completadas. Volumen = Σ peso × repeticiones de las series completadas.",
      });
    }
    case "listar_sesiones": {
      const { sesiones, series } = await data.entrenos(rango);
      return out({ rango, total_en_rango: sesiones.length, sesiones: sesionesConSeries(sesiones, series, (a.limite as number) ?? 10) });
    }
    case "detalle_sesion": {
      const det = await data.detalle({ sesionId: a.sesion_id as string | undefined, fecha: a.fecha as string | undefined });
      if (!det) return out({ encontrada: false, mensaje: "No hay ninguna sesión completada con esos datos." });
      return out({ encontrada: true, sesion: det });
    }
    case "records_personales": {
      const { series } = await data.entrenos(rango);
      let prs = personalRecords(series);
      if (typeof a.ejercicio === "string") {
        const ids = new Set(resolverEjercicio(series, a.ejercicio).map((e) => e.id));
        prs = prs.filter((p) => ids.has(p.ejercicio_id));
      }
      return out({ rango, records: prs, nota: NOTA_1RM });
    }
    case "volumen": {
      const { sesiones, series } = await data.entrenos(rango);
      const agrupar = (a.agrupar as string) ?? "semana";
      const periodos =
        agrupar === "mes"
          ? monthlySummary(sesiones, series).map(({ mes, sesiones: n, series: s, volumen }) => ({ periodo: mes, sesiones: n, series: s, volumen }))
          : weeklyStats(sesiones, series).map(({ semana, sesiones: n, series: s, volumen, series_por_grupo }) => ({ periodo: semana, sesiones: n, series: s, volumen, series_por_grupo }));
      return out({
        rango,
        agrupar,
        totales: { sesiones: sesiones.length, series: series.length, volumen_kg: vol(series) },
        periodos,
        distribucion_muscular: muscleDistribution(series),
        nota: "Semanas de lunes a domingo (periodo = fecha del lunes). Volumen = Σ peso × repeticiones.",
      });
    }
    case "progreso_ejercicio": {
      const { series } = await data.entrenos(rango);
      const candidatos = resolverEjercicio(series, a.ejercicio as string);
      if (candidatos.length === 0) return out({ encontrado: false, mensaje: "No hay series de ese ejercicio en el periodo. Prueba buscar_ejercicios." });
      if (candidatos.length > 1) {
        return out({ encontrado: false, mensaje: "Varios ejercicios coinciden; repite con el nombre exacto o el id.", candidatos: candidatos.slice(0, 20).map(({ id, nombre }) => ({ id, nombre })) });
      }
      const e = candidatos[0];
      const evolucion = loadEvolution(series, e.id).map((p) => ({ fecha: p.fecha, top_peso: p.top_peso, top_reps: p.top_reps, rm_estimado: p.rm_estimado, volumen: p.volumen, series: p.series }));
      const conPeso = evolucion.filter((p) => p.top_peso != null);
      const ini = conPeso[0];
      const fin = conPeso[conPeso.length - 1];
      const pct = (x: number | null, y: number | null) => (x != null && y != null && x > 0 ? round1(((y - x) / x) * 100) : null);
      return out({
        encontrado: true,
        rango,
        ejercicio: { id: e.id, nombre: e.nombre, grupo_muscular: e.grupo_muscular },
        record: personalRecords(series).find((p) => p.ejercicio_id === e.id) ?? null,
        mejora:
          ini && fin && ini !== fin
            ? {
                desde: { fecha: ini.fecha, top_peso: ini.top_peso, top_reps: ini.top_reps, rm_estimado: ini.rm_estimado },
                hasta: { fecha: fin.fecha, top_peso: fin.top_peso, top_reps: fin.top_reps, rm_estimado: fin.rm_estimado },
                cambio_top_peso_kg: fin.top_peso != null && ini.top_peso != null ? round1(fin.top_peso - ini.top_peso) : null,
                cambio_top_peso_pct: pct(ini.top_peso, fin.top_peso),
                cambio_rm_estimado_pct: pct(ini.rm_estimado, fin.rm_estimado),
              }
            : null,
        sesiones: evolucion.length,
        evolucion,
        nota: NOTA_1RM,
      });
    }
    case "comparar_periodos": {
      const fechas = ["desde_a", "hasta_a", "desde_b", "hasta_b"].filter((k) => k in a);
      if (fechas.length > 0 && fechas.length < 4) throw new ToolInputError("Para comparar rangos da desde_a, hasta_a, desde_b y hasta_b");
      if (fechas.length === 4) {
        const per = async (desde: string, hasta: string) => {
          const { sesiones, series } = await data.entrenos({ desde, hasta });
          return { desde, hasta, sesiones: sesiones.length, series: series.length, volumen: vol(series), distribucion_muscular: muscleDistribution(series) };
        };
        const [A, B] = await Promise.all([per(a.desde_a as string, a.hasta_a as string), per(a.desde_b as string, a.hasta_b as string)]);
        const pct = (x: number, y: number) => (x > 0 ? round1(((y - x) / x) * 100) : null);
        return out({ periodo_a: A, periodo_b: B, variacion_b_frente_a_pct: { sesiones: pct(A.sesiones, B.sesiones), series: pct(A.series, B.series), volumen: pct(A.volumen, B.volumen) } });
      }
      const dias = (a.dias as number) ?? 28;
      const { sesiones, series } = await data.entrenos({ desde: addDays(hoy, -(2 * dias - 1)), hasta: hoy });
      return out({ dias, ...comparePeriods(sesiones, series, hoy, dias) });
    }
    case "buscar_ejercicios": {
      const { series } = await data.entrenos({ desde: null, hasta: null });
      let lista = ejerciciosDe(series);
      if (typeof a.texto === "string" && a.texto.trim()) {
        const n = norm(a.texto);
        lista = lista.filter((e) => norm(e.nombre).includes(n));
      }
      return out({ ejercicios: lista.slice(0, 200) });
    }
  }
  throw new ToolInputError(`Herramienta desconocida: ${name}`);
}
