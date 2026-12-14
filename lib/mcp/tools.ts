import { loadEvolution, monthlySummary, muscleDistribution, personalRecords, weeklyStats, type SerieRow } from "@/lib/stats/training";
import { isIsoDate } from "@/lib/stats/load";
import type { McpData, Rango } from "./data";

/**
 * Herramientas del MCP: SOLO LECTURA de las sesiones y estadísticas del
 * usuario del token. Ninguna acepta user_id, email ni identificadores de
 * otra persona: `additionalProperties: false` y validación estricta.
 * No devuelven comentarios de sesión, notas del entrenador ni datos de salud.
 */

type Prop =
  | { type: "string"; description: string; maxLength?: number; enum?: string[]; format?: "date" }
  | { type: "integer"; description: string; minimum: number; maximum: number };

type InputSchema = { type: "object"; properties: Record<string, Prop>; required?: string[]; additionalProperties: false };

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: InputSchema;
  annotations: { readOnlyHint: true; destructiveHint: false; idempotentHint: true; openWorldHint: false };
};

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const desde: Prop = { type: "string", format: "date", description: "Fecha inicial incluida (YYYY-MM-DD). Opcional." };
const hasta: Prop = { type: "string", format: "date", description: "Fecha final incluida (YYYY-MM-DD). Opcional." };
const ejercicio: Prop = { type: "string", maxLength: 100, description: "Nombre (o parte) del ejercicio, o su id de catálogo." };

export const TOOLS: ToolDef[] = [
  {
    name: "listar_sesiones",
    title: "Mis sesiones",
    description: "Sesiones de entrenamiento completadas del usuario autenticado, de la más reciente a la más antigua, con sus series hechas (peso y repeticiones).",
    inputSchema: {
      type: "object",
      properties: { desde, hasta, limite: { type: "integer", minimum: 1, maximum: 100, description: "Máximo de sesiones (por defecto 20)." } },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "records_personales",
    title: "Mis récords",
    description: "Récord por ejercicio (mejor peso con sus repeticiones y fecha) y 1RM ESTIMADO con la fórmula de Epley (no medido).",
    inputSchema: { type: "object", properties: { ejercicio, desde, hasta }, additionalProperties: false },
    annotations: RO,
  },
  {
    name: "volumen",
    title: "Mi volumen",
    description: "Volumen (peso × repeticiones), series y sesiones por semana o por mes, y distribución de series por grupo muscular.",
    inputSchema: {
      type: "object",
      properties: { desde, hasta, agrupar: { type: "string", enum: ["semana", "mes"], description: "Agrupación (por defecto semana)." } },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "progreso_ejercicio",
    title: "Progreso de un ejercicio",
    description: "Evolución por sesión de un ejercicio: carga máxima, repeticiones, series, volumen y 1RM estimado.",
    inputSchema: { type: "object", properties: { ejercicio, desde, hasta }, required: ["ejercicio"], additionalProperties: false },
    annotations: RO,
  },
  {
    name: "buscar_ejercicios",
    title: "Mis ejercicios",
    description: "Ejercicios que el usuario ha entrenado, con número de series y última fecha. Útil para obtener el id de un ejercicio.",
    inputSchema: { type: "object", properties: { texto: { type: "string", maxLength: 100, description: "Filtro por nombre. Opcional." } }, additionalProperties: false },
    annotations: RO,
  },
];

export class ToolInputError extends Error {}

export function validateArgs(def: ToolDef, raw: unknown): Record<string, string | number> {
  const args = raw ?? {};
  if (typeof args !== "object" || Array.isArray(args)) throw new ToolInputError("Los argumentos deben ser un objeto");
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    const p = def.inputSchema.properties[k];
    if (!p) throw new ToolInputError(`Parámetro no admitido: ${k}`);
    if (p.type === "integer") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < p.minimum || v > p.maximum) throw new ToolInputError(`${k}: entero entre ${p.minimum} y ${p.maximum}`);
      out[k] = v;
    } else {
      if (typeof v !== "string") throw new ToolInputError(`${k}: debe ser texto`);
      if (p.maxLength && v.length > p.maxLength) throw new ToolInputError(`${k}: demasiado largo`);
      if (p.enum && !p.enum.includes(v)) throw new ToolInputError(`${k}: valor no admitido`);
      if (p.format === "date" && !isIsoDate(v)) throw new ToolInputError(`${k}: fecha YYYY-MM-DD no válida`);
      out[k] = v;
    }
  }
  for (const r of def.inputSchema.required ?? []) if (!(r in out)) throw new ToolInputError(`Falta el parámetro ${r}`);
  if (typeof out.desde === "string" && typeof out.hasta === "string" && out.desde > out.hasta) throw new ToolInputError("desde no puede ser posterior a hasta");
  return out;
}

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  return exactos.length ? exactos : todos.filter((e) => norm(e.nombre).includes(n));
}

export type ToolResult = { structured: Record<string, unknown>; isError?: boolean };

export async function runTool(name: string, rawArgs: unknown, data: McpData): Promise<ToolResult> {
  const def = TOOLS.find((t) => t.name === name);
  if (!def) throw new ToolInputError(`Herramienta desconocida: ${name}`);
  const a = validateArgs(def, rawArgs);
  const rango: Rango = { desde: (a.desde as string) ?? null, hasta: (a.hasta as string) ?? null };
  const nota1rm = "rm_estimado es una ESTIMACIÓN (fórmula de Epley, series de 1–12 repeticiones), no un 1RM medido.";

  switch (name) {
    case "listar_sesiones": {
      const [sesiones, series] = await Promise.all([data.sesiones(rango), data.series(rango)]);
      const limite = (a.limite as number) ?? 20;
      const recientes = [...sesiones].sort((x, y) => y.fecha.localeCompare(x.fecha) || y.id.localeCompare(x.id)).slice(0, limite);
      return {
        structured: {
          rango,
          total_en_rango: sesiones.length,
          sesiones: recientes.map((s) => {
            const propias = series.filter((r) => r.sesion_id === s.id);
            const porEj = new Map<string, { ejercicio: string; series: Array<{ serie: number; peso: number | null; reps: number | null }> }>();
            for (const r of propias) {
              const k = r.ejercicio_id ?? r.ejercicio_nombre ?? "?";
              const e = porEj.get(k) ?? { ejercicio: r.ejercicio_nombre ?? "Ejercicio", series: [] };
              e.series.push({ serie: r.numero_serie, peso: r.peso, reps: r.repeticiones });
              porEj.set(k, e);
            }
            return { fecha: s.fecha, nombre: s.nombre ?? null, duracion_minutos: s.duracion_minutos, rpe: s.rpe, ejercicios: [...porEj.values()] };
          }),
        },
      };
    }
    case "records_personales": {
      const series = await data.series(rango);
      let prs = personalRecords(series);
      if (typeof a.ejercicio === "string") {
        const ids = new Set(resolverEjercicio(series, a.ejercicio).map((e) => e.id));
        prs = prs.filter((p) => ids.has(p.ejercicio_id));
      }
      return { structured: { rango, records: prs, nota: nota1rm } };
    }
    case "volumen": {
      const [sesiones, series] = await Promise.all([data.sesiones(rango), data.series(rango)]);
      const agrupar = (a.agrupar as string) ?? "semana";
      const periodos =
        agrupar === "mes"
          ? monthlySummary(sesiones, series).map(({ mes, sesiones: n, series: s, volumen }) => ({ periodo: mes, sesiones: n, series: s, volumen }))
          : weeklyStats(sesiones, series).map(({ semana, sesiones: n, series: s, volumen, series_por_grupo }) => ({ periodo: semana, sesiones: n, series: s, volumen, series_por_grupo }));
      const volumen = Math.round(periodos.reduce((x, p) => x + p.volumen, 0) * 10) / 10;
      return {
        structured: {
          rango,
          agrupar,
          totales: { sesiones: sesiones.length, series: series.length, volumen_kg: volumen },
          periodos,
          distribucion_muscular: muscleDistribution(series),
          nota: "Volumen = suma de peso × repeticiones de las series completadas.",
        },
      };
    }
    case "progreso_ejercicio": {
      const series = await data.series(rango);
      const candidatos = resolverEjercicio(series, a.ejercicio as string);
      if (candidatos.length === 0) return { structured: { encontrado: false, mensaje: "No hay series de ese ejercicio en el rango." } };
      if (candidatos.length > 1) {
        return { structured: { encontrado: false, mensaje: "Varios ejercicios coinciden; repite con el id.", candidatos: candidatos.slice(0, 20).map(({ id, nombre }) => ({ id, nombre })) } };
      }
      const e = candidatos[0];
      return {
        structured: {
          encontrado: true,
          rango,
          ejercicio: { id: e.id, nombre: e.nombre, grupo_muscular: e.grupo_muscular },
          record: personalRecords(series).find((p) => p.ejercicio_id === e.id) ?? null,
          evolucion: loadEvolution(series, e.id).map(({ sesion_id: _omit, ...p }) => p),
          nota: nota1rm,
        },
      };
    }
    case "buscar_ejercicios": {
      const series = await data.series({ desde: null, hasta: null });
      let lista = ejerciciosDe(series);
      if (typeof a.texto === "string" && a.texto.trim()) {
        const n = norm(a.texto);
        lista = lista.filter((e) => norm(e.nombre).includes(n));
      }
      return { structured: { ejercicios: lista.slice(0, 200) } };
    }
  }
  throw new ToolInputError(`Herramienta desconocida: ${name}`);
}
