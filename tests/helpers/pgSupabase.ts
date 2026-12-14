import type { PGlite, Transaction } from "@electric-sql/pglite";
import type { McpData, Rango } from "@/lib/mcp/data";
import type { SerieRow, SesionRow } from "@/lib/stats/training";

export { PG_IDS, sessionOf, createPgSupabase } from "./pgFixture.mjs";

export type Claims = Record<string, unknown> | null;

/** Ejecuta como PostgREST: rol según claims (anon si null) y request.jwt.claims. */
export async function asRole<T>(db: PGlite, claims: Claims, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [claims ? JSON.stringify(claims) : ""]);
    await tx.exec(claims ? "set local role authenticated" : "set local role anon");
    return fn(tx);
  });
}

/** Simula una petición PostgREST: claims + request.path, pasando por mcp_pre_request(). */
export async function viaApi<T = Record<string, unknown>>(db: PGlite, claims: Claims, path: string, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true), set_config('request.path', $2, true)", [claims ? JSON.stringify(claims) : "", path]);
    await tx.exec(claims ? "set local role authenticated" : "set local role anon");
    await tx.query("select public.mcp_pre_request()");
    return (await tx.query<T>(sql, params)).rows;
  });
}

export async function rows<T = Record<string, unknown>>(db: PGlite, claims: Claims, sql: string, params: unknown[] = []): Promise<T[]> {
  return asRole(db, claims, async (tx) => (await tx.query<T>(sql, params)).rows);
}

export async function grant(db: PGlite, sql: string) {
  await db.exec(sql);
}

/** McpData real contra PGlite: mismas funciones SQL que llama producción vía RPC. */
export function pgMcpData(db: PGlite, claims: Claims): McpData {
  const num = (x: unknown) => (x == null ? null : Number(x));
  return {
    async accessOk() {
      const r = await rows<{ ok: boolean }>(db, claims, "select public.mcp_access_ok() as ok");
      return r[0]?.ok === true;
    },
    async sesiones(r: Rango) {
      const out = await rows<SesionRow>(db, claims, "select * from public.mcp_mis_sesiones($1::date, $2::date)", [r.desde, r.hasta]);
      return out.map((s) => ({ ...s, duracion_minutos: num(s.duracion_minutos), rpe: num(s.rpe) }));
    },
    async series(r: Rango) {
      const out = await rows<SerieRow>(db, claims, "select * from public.mcp_mis_series($1::date, $2::date)", [r.desde, r.hasta]);
      return out.map((s) => ({ ...s, peso: num(s.peso), repeticiones: num(s.repeticiones) as number | null, numero_serie: Number(s.numero_serie) }));
    },
  };
}
