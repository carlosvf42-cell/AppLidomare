import type { SupabaseClient } from "@supabase/supabase-js";
import { loadTraining, todayLocal } from "@/lib/stats/load";
import type { SerieRow, SesionRow } from "@/lib/stats/training";

/**
 * Datos del MCP. El userId sale SOLO de la validación del token (nunca de
 * los argumentos de una herramienta). Todas las consultas filtran por ese
 * usuario; las de detalle, por una sesión ya comprobada como suya.
 *
 * Nunca se leen: comentarios de sesión, notas del entrenador, salud
 * (wellness, valoraciones), perfiles ni datos de otras personas.
 */
export type Rango = { desde: string | null; hasta: string | null };

export type DetalleSesion = {
  id: string;
  fecha: string;
  nombre: string | null;
  duracion_minutos: number | null;
  rpe: number | null;
  fuerza: Array<{ ejercicio: string; grupo_muscular: string | null; series: Array<{ serie: number; peso: number | null; reps: number | null; completada: boolean }> }>;
  cardio: Array<{ bloque: string | null; maquina: string | null; modo: string | null; rondas: Array<Record<string, number | boolean | null>> }>;
  funcional: Array<{ bloque: string | null; formato: string | null; tiempo_minutos: number | null; registros: Array<Record<string, string | number | null>> }>;
  secciones_no_disponibles: string[];
};

export interface McpData {
  hoy(): string;
  entrenos(r: Rango): Promise<{ sesiones: SesionRow[]; series: SerieRow[] }>;
  /** Sesión completada del usuario: por id, o la última de una fecha, o la última. */
  detalle(q: { sesionId?: string; fecha?: string }): Promise<DetalleSesion | null>;
}

type Row = Record<string, unknown>;
const CHUNK = 200;
const num = (v: unknown) => (v == null || v === "" ? null : Number(v));
const str = (v: unknown) => (typeof v === "string" ? v : null);

async function porIds(db: SupabaseClient, tabla: string, cols: string, ids: string[]): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  const unicos = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unicos.length; i += CHUNK) {
    const { data, error } = await db.from(tabla).select(cols).in("id", unicos.slice(i, i + CHUNK));
    if (error) throw new Error(tabla);
    for (const r of (data ?? []) as unknown as Row[]) out.set(String(r.id), r);
  }
  return out;
}

async function nombresDeSesiones(db: SupabaseClient, userId: string, sesiones: Array<{ id: string }>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = sesiones.map((s) => s.id);
  const entPorSes = new Map<string, string>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await db.from("sesiones").select("id, entreno_id, user_id").eq("user_id", userId).in("id", ids.slice(i, i + CHUNK));
    if (error) return out;
    for (const r of (data ?? []) as Row[]) if (r.user_id === userId && r.entreno_id) entPorSes.set(String(r.id), String(r.entreno_id));
  }
  const ents = [...new Set(entPorSes.values())];
  for (let i = 0; i < ents.length; i += CHUNK) {
    const { data, error } = await db.from("entrenos_antifragil").select("id, nombre, user_id").eq("user_id", userId).in("id", ents.slice(i, i + CHUNK));
    if (error) return out;
    const nom = new Map(((data ?? []) as Row[]).filter((r) => r.user_id === userId).map((r) => [String(r.id), str(r.nombre)]));
    for (const [s, e] of entPorSes) {
      const n = nom.get(e);
      if (n) out.set(s, n);
    }
  }
  return out;
}

export function serviceMcpData(db: SupabaseClient, userId: string, opts: { hoy?: () => string } = {}): McpData {
  const cache = new Map<string, Promise<{ sesiones: SesionRow[]; series: SerieRow[] }>>();
  return {
    hoy: opts.hoy ?? (() => todayLocal()),
    entrenos(r) {
      const k = `${r.desde}|${r.hasta}`;
      if (!cache.has(k)) {
        cache.set(
          k,
          (async () => {
            const t = await loadTraining(db, userId, r);
            const nombres = await nombresDeSesiones(db, userId, t.sesiones);
            return { sesiones: t.sesiones.map((s) => ({ ...s, nombre: nombres.get(s.id) ?? null })), series: t.series };
          })()
        );
      }
      return cache.get(k)!;
    },
    async detalle(q) {
      let sq = db.from("sesiones").select("id, fecha, duracion_minutos, rpe, entreno_id, user_id").eq("user_id", userId).eq("completada", true);
      if (q.sesionId) sq = sq.eq("id", q.sesionId);
      if (q.fecha) sq = sq.eq("fecha", q.fecha);
      const { data, error } = await sq.order("fecha", { ascending: false }).order("id", { ascending: false }).limit(1);
      if (error) throw new Error("sesiones");
      const s = ((data ?? []) as Row[]).find((r) => r.user_id === userId);
      if (!s) return null;
      const id = String(s.id);
      const faltan: string[] = [];
      const seccion = async <T>(nombre: string, fn: () => Promise<T>, vacio: T): Promise<T> => {
        try {
          return await fn();
        } catch {
          faltan.push(nombre);
          return vacio;
        }
      };
      const nombre = (await nombresDeSesiones(db, userId, [{ id }])).get(id) ?? null;

      const fuerza = await seccion(
        "fuerza",
        async () => {
          const { data: sr, error: e } = await db.from("series_realizadas").select("id, sesion_id, ejercicio_catalogo_id, numero_serie, peso, repeticiones, completada").eq("sesion_id", id);
          if (e) throw e;
          const rows = ((sr ?? []) as Row[]).filter((r) => r.sesion_id === id);
          const cat = await porIds(db, "ejercicios", "id, nombre, grupo_muscular", rows.map((r) => String(r.ejercicio_catalogo_id ?? "")));
          const grupos = new Map<string, DetalleSesion["fuerza"][number]>();
          for (const r of rows.sort((a, b) => Number(a.numero_serie) - Number(b.numero_serie))) {
            const k = String(r.ejercicio_catalogo_id ?? `r:${r.id}`);
            const c = r.ejercicio_catalogo_id ? cat.get(String(r.ejercicio_catalogo_id)) : undefined;
            if (!grupos.has(k)) grupos.set(k, { ejercicio: str(c?.nombre) ?? "Ejercicio", grupo_muscular: str(c?.grupo_muscular), series: [] });
            grupos.get(k)!.series.push({ serie: Number(r.numero_serie), peso: num(r.peso), reps: num(r.repeticiones), completada: r.completada !== false });
          }
          return [...grupos.values()];
        },
        [] as DetalleSesion["fuerza"]
      );

      const cardio = await seccion(
        "cardio",
        async () => {
          const out: DetalleSesion["cardio"] = [];
          const fuentes: Array<{ tabla: string; cols: string; bloques: string; bcols: string }> = [
            { tabla: "series_cardio_antifragil", cols: "sesion_id, bloque_id, numero_ronda, watts, calorias_real, distancia_metros_real, calorias_total_real, completada", bloques: "bloques_cardio", bcols: "id, nombre, maquina, modo" },
            { tabla: "registros_cardio", cols: "sesion_id, bloque_id, maquina, numero_ronda, watts, calorias_real, distancia_metros_real, duracion_seg_real, completada", bloques: "rutina_bloques_cardio", bcols: "id, nombre, modo" },
          ];
          for (const f of fuentes) {
            const { data: rr, error: e } = await db.from(f.tabla).select(f.cols).eq("sesion_id", id).order("numero_ronda", { ascending: true });
            if (e) throw e;
            const rows = ((rr ?? []) as unknown as Row[]).filter((r) => r.sesion_id === id);
            if (!rows.length) continue;
            const bl = await porIds(db, f.bloques, f.bcols, rows.map((r) => String(r.bloque_id ?? "")));
            const porBloque = new Map<string, DetalleSesion["cardio"][number]>();
            for (const r of rows) {
              const k = String(r.bloque_id ?? "-");
              const b = bl.get(k);
              if (!porBloque.has(k)) porBloque.set(k, { bloque: str(b?.nombre), maquina: str(b?.maquina) ?? str(r.maquina), modo: str(b?.modo), rondas: [] });
              const OMITIR = new Set(["sesion_id", "bloque_id", "maquina"]);
              porBloque.get(k)!.rondas.push(Object.fromEntries(Object.entries(r).filter(([kk]) => !OMITIR.has(kk)).map(([kk, v]) => [kk, typeof v === "boolean" ? v : num(v)])));
            }
            out.push(...porBloque.values());
          }
          return out;
        },
        [] as DetalleSesion["cardio"]
      );

      const funcional = await seccion(
        "funcional",
        async () => {
          const out: DetalleSesion["funcional"] = [];
          // Antifrágil (registrado por el entrenador)
          const { data: ra, error: e1 } = await db.from("registros_funcional").select("sesion_id, ejercicio_funcional_id, kg, reps_real, calorias_real, metros_real").eq("sesion_id", id);
          if (e1) throw e1;
          const rowsA = ((ra ?? []) as Row[]).filter((r) => r.sesion_id === id);
          if (rowsA.length) {
            const ef = await porIds(db, "ejercicios_funcional", "id, tipo, nombre_ejercicio, bloque_id, ejercicio_id", rowsA.map((r) => String(r.ejercicio_funcional_id ?? "")));
            const bl = await porIds(db, "bloques_funcional", "id, nombre, formato, tiempo_minutos", [...ef.values()].map((x) => String(x.bloque_id ?? "")));
            const cat = await porIds(db, "ejercicios", "id, nombre", [...ef.values()].map((x) => String(x.ejercicio_id ?? "")));
            const porBloque = new Map<string, DetalleSesion["funcional"][number]>();
            for (const r of rowsA) {
              const e = ef.get(String(r.ejercicio_funcional_id));
              const k = String(e?.bloque_id ?? "-");
              const b = bl.get(k);
              if (!porBloque.has(k)) porBloque.set(k, { bloque: str(b?.nombre), formato: str(b?.formato), tiempo_minutos: num(b?.tiempo_minutos), registros: [] });
              const nombreEj = str(e?.nombre_ejercicio) ?? str(cat.get(String(e?.ejercicio_id ?? ""))?.nombre);
              porBloque.get(k)!.registros.push({ ejercicio: nombreEj, tipo: str(e?.tipo), kg: num(r.kg), reps: num(r.reps_real), calorias: num(r.calorias_real), metros: num(r.metros_real) });
            }
            out.push(...porBloque.values());
          }
          // Rutinas del propio usuario
          const { data: ru, error: e2 } = await db.from("registros_funcional_user").select("sesion_id, bloque_id, nombre_ejercicio, kg, reps_real, calorias_real, metros_real").eq("sesion_id", id);
          if (e2) throw e2;
          const rowsU = ((ru ?? []) as Row[]).filter((r) => r.sesion_id === id);
          if (rowsU.length) {
            const bl = await porIds(db, "rutina_bloques_funcional", "id, nombre, formato, tiempo_minutos", rowsU.map((r) => String(r.bloque_id ?? "")));
            const porBloque = new Map<string, DetalleSesion["funcional"][number]>();
            for (const r of rowsU) {
              const k = String(r.bloque_id ?? "-");
              const b = bl.get(k);
              if (!porBloque.has(k)) porBloque.set(k, { bloque: str(b?.nombre), formato: str(b?.formato), tiempo_minutos: num(b?.tiempo_minutos), registros: [] });
              porBloque.get(k)!.registros.push({ ejercicio: str(r.nombre_ejercicio), tipo: null, kg: num(r.kg), reps: num(r.reps_real), calorias: num(r.calorias_real), metros: num(r.metros_real) });
            }
            out.push(...porBloque.values());
          }
          return out;
        },
        [] as DetalleSesion["funcional"]
      );

      return { id, fecha: String(s.fecha).slice(0, 10), nombre, duracion_minutos: num(s.duracion_minutos), rpe: num(s.rpe), fuerza, cardio, funcional, secciones_no_disponibles: faltan };
    },
  };
}
