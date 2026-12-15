/**
 * Postgres local (PGlite) con lo imprescindible de Supabase (roles,
 * auth.users, auth.uid()) y la migración REAL del MCP aplicada tal cual.
 * Compartido por vitest y por la prueba e2e. Datos 100 % ficticios.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

export const MIGRACION = new URL("../../docs/migraciones-pendientes/20261215110000_mcp_oauth_propio.sql", import.meta.url);
export const REVERSION = new URL("../../docs/migraciones-pendientes/20261215110000_mcp_oauth_propio.reversion.sql", import.meta.url);

const BASE = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
grant usage on schema public to anon, authenticated, service_role;
-- Como en Supabase: EXECUTE por defecto para anon/authenticated en public.
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

/** @param {string[]} userIds @param {{ migrar?: boolean }} [o] */
export async function createMcpDb(userIds, o = {}) {
  const db = new PGlite();
  await db.exec(BASE);
  for (const id of userIds) await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id.slice(0, 4)}@example.test`]);
  if (o.migrar !== false) await db.exec(readFileSync(MIGRACION, "utf8"));
  return db;
}

/**
 * Llamada RPC como la hace PostgREST: rol, argumentos con nombre y error
 * con código. Por defecto como service_role (el servidor de la app).
 * @param {import("@electric-sql/pglite").PGlite} db
 * @param {string} [role]
 */
export function pgRpc(db, role = "service_role") {
  /** @param {string} fn @param {Record<string, unknown>} args */
  return async (fn, args) => {
    if (!/^mcp_[a-z_]+$/.test(fn)) throw Object.assign(new Error(`función no admitida: ${fn}`), { code: "PGRST202" });
    const keys = Object.keys(args);
    const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`;
    return db.transaction(async (tx) => {
      await tx.exec(`set local role ${role}`);
      const res = await tx.query(sql, keys.map((k) => args[k]));
      return res.rows[0]?.r ?? null;
    });
  };
}
