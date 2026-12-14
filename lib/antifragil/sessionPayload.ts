/**
 * Validación del guardado de una sesión en vivo. Pura: recibe el cuerpo y
 * los ids que pertenecen REALMENTE al entreno de esa sesión (leídos en
 * servidor) y devuelve filas listas para insertar, con campos en lista
 * blanca. Cualquier id ajeno al entreno invalida la petición.
 */

export type AllowedIds = {
  /** ejercicios_fuerza.id → ejercicios.id (catálogo) o null */
  fuerza: Map<string, string | null>;
  cardioBloques: Set<string>;
  funcional: Set<string>;
};

export type SessionRows = {
  seriesFuerza: Array<{ ejercicio_catalogo_id: string | null; numero_serie: number; repeticiones: number | null; peso: number | null; completada: true }>;
  seriesCardio: Array<{ bloque_id: string; numero_ronda: number; watts: number | null; calorias_real: number | null; distancia_metros_real: number | null; calorias_total_real: number | null; completada: boolean }>;
  registrosFuncional: Array<{ ejercicio_funcional_id: string; kg: number | null; reps_real: number | null; calorias_real: number | null; metros_real: number | null }>;
  resumen: { rpe: number | null; comentario: string | null; duracion_minutos: number | null; tipo_resumen: string | null };
};

const TIPOS = new Set(["fuerza", "cardio", "funcional", "mixto"]);

function num(v: unknown, min: number, max: number, int = false): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new PayloadError(`Valor fuera de rango: ${String(v)}`);
  return int ? Math.round(n) : n;
}

export class PayloadError extends Error {}

type Obj = Record<string, unknown>;
const asArray = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Obj[]) : []);

export function buildSessionRows(body: unknown, allowed: AllowedIds): SessionRows {
  if (!body || typeof body !== "object") throw new PayloadError("Cuerpo no válido");
  const b = body as Obj;

  const seriesFuerza: SessionRows["seriesFuerza"] = [];
  for (const s of asArray(b.series_fuerza)) {
    const id = s.ejercicio_fuerza_id;
    if (typeof id !== "string" || !allowed.fuerza.has(id)) throw new PayloadError("Ejercicio ajeno a este entreno");
    // Solo se guardan series realmente hechas: una serie sugerida (p. ej.
    // copiada de la sesión anterior) que no se marcó no es un dato real.
    if (s.completada !== true) continue;
    seriesFuerza.push({
      ejercicio_catalogo_id: allowed.fuerza.get(id) ?? null,
      numero_serie: num(s.numero_serie, 1, 100, true) ?? 1,
      repeticiones: num(s.repeticiones, 0, 1000, true),
      peso: num(s.peso, 0, 1000),
      completada: true,
    });
  }

  const seriesCardio: SessionRows["seriesCardio"] = [];
  for (const r of asArray(b.series_cardio)) {
    const bid = r.bloque_id;
    if (typeof bid !== "string" || !allowed.cardioBloques.has(bid)) throw new PayloadError("Bloque ajeno a este entreno");
    seriesCardio.push({
      bloque_id: bid,
      numero_ronda: num(r.numero_ronda, 1, 500, true) ?? 1,
      watts: num(r.watts, 0, 5000),
      calorias_real: num(r.calorias_real, 0, 10000),
      distancia_metros_real: num(r.distancia_metros_real, 0, 200000),
      calorias_total_real: num(r.calorias_total_real, 0, 10000),
      completada: r.completada === true,
    });
  }

  const registrosFuncional: SessionRows["registrosFuncional"] = [];
  for (const r of asArray(b.registros_funcional)) {
    const id = r.ejercicio_funcional_id;
    if (typeof id !== "string" || !allowed.funcional.has(id)) throw new PayloadError("Ejercicio funcional ajeno a este entreno");
    registrosFuncional.push({
      ejercicio_funcional_id: id,
      kg: num(r.kg, 0, 1000),
      reps_real: num(r.reps_real, 0, 10000, true),
      calorias_real: num(r.calorias_real, 0, 10000),
      metros_real: num(r.metros_real, 0, 200000),
    });
  }

  const comentario = typeof b.comentario === "string" ? b.comentario.trim().slice(0, 2000) || null : null;
  const tipo = typeof b.tipo_resumen === "string" && TIPOS.has(b.tipo_resumen) ? b.tipo_resumen : null;
  return {
    seriesFuerza,
    seriesCardio,
    registrosFuncional,
    resumen: {
      rpe: num(b.rpe, 1, 10, true),
      comentario,
      duracion_minutos: num(b.duracion_minutos, 1, 600, true),
      tipo_resumen: tipo,
    },
  };
}
