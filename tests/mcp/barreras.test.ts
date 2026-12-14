import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { createPgSupabase, PG_IDS as I, rows, viaApi, sessionOf } from "../helpers/pgSupabase";

/**
 * Lo que las políticas RLS NO contienen (funciones SECURITY DEFINER, vistas,
 * Storage) y cómo lo cubren las barreras del MCP y la corrección de get_acwr.
 * Datos ficticios. La get_acwr del fixture reproduce un riesgo típico; el
 * cuerpo real de producción hay que auditarlo (docs/mcp/auditoria-seguridad.sql).
 */
const oauth = (sub: string) => ({ sub, role: "authenticated", aud: "authenticated", client_id: "cli-ok", session_id: sessionOf(sub) });
const sesion = (sub: string) => ({ sub, role: "authenticated", aud: "authenticated" });
const acwr = async (db: PGlite, claims: Record<string, unknown>, de: string) => Number((await rows<{ v: string }>(db, claims, "select public.get_acwr($1) as v", [de]))[0].v);

describe("riesgo de get_acwr (SECURITY DEFINER sin comprobar el usuario)", () => {
  let antes: PGlite;
  let despues: PGlite;
  beforeAll(async () => {
    antes = await createPgSupabase({ mcp: false });
    despues = await createPgSupabase({ mcp: false, acwrFix: true });
  }, 60_000);

  it("SIN corrección: un usuario con sesión lee la carga de otro (fuga)", async () => {
    expect(await acwr(antes, sesion(I.a), I.b)).toBeGreaterThan(0);
  });
  it("CON corrección: lo propio igual que antes; lo ajeno, nada; anónimo, sin permiso", async () => {
    expect(await acwr(despues, sesion(I.a), I.a)).toBe(await acwr(antes, sesion(I.a), I.a));
    expect(await acwr(despues, sesion(I.a), I.b)).toBe(0);
    await expect(rows(despues, null, "select public.get_acwr($1)", [I.a])).rejects.toThrow(/permission denied/);
  });
});

describe("barreras del MCP más allá de las políticas", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createPgSupabase();
    await db.exec(`insert into public.mcp_access (user_id, enabled, allowed_client_ids) values ('${I.a}', true, array['cli-ok'])`);
  }, 60_000);

  it("la migración informa de lo que las políticas no cubren", async () => {
    const { r } = (await db.query<{ r: { vistas_sin_invoker: string[]; funciones_definer: string[] } }>("select public.mcp_apply_guards() as r")).rows[0];
    expect(r.vistas_sin_invoker).toContain("v_resumen_sesiones");
    expect(r.funciones_definer).toContain("public.get_acwr(uuid)");
  });
  it("pre-request: un token OAuth solo puede llamar a las 3 funciones MCP", async () => {
    for (const path of ["/sesiones", "/v_resumen_sesiones", "/rpc/get_acwr", "/rpc/resolve", "/notas_entrenador", "/rpc/mcp_access_allowed"]) {
      await expect(viaApi(db, oauth(I.a), path, "select 1"), path).rejects.toThrow(/MCP_SOLO_LECTURA/);
    }
    for (const fn of ["mcp_access_ok", "mcp_mis_sesiones", "mcp_mis_series"]) {
      await expect(viaApi(db, oauth(I.a), `/rpc/${fn}`, "select 1")).resolves.toHaveLength(1);
    }
  });
  it("pre-request: la app normal y los anónimos no se ven afectados", async () => {
    expect(await viaApi(db, sesion(I.a), "/sesiones", "select id from public.sesiones")).toHaveLength(3);
    await expect(viaApi(db, null, "/login", "select 1")).resolves.toHaveLength(1);
  });
  it("pre-request activada en el rol authenticator de PostgREST", async () => {
    const r = await db.query<{ c: string[] }>("select rolconfig as c from pg_roles where rolname = 'authenticator'");
    expect(r.rows[0].c).toContain("pgrst.db_pre_request=public.mcp_pre_request");
  });
  it("la migración se niega a pisar otra pre-request existente", async () => {
    const otra = await createPgSupabase({ mcp: false });
    await otra.exec("alter role authenticator set pgrst.db_pre_request = 'public.otra_cosa'");
    const sql = readFileSync("docs/migraciones-pendientes/20261214130000_mcp_solo_lectura.sql", "utf8");
    await expect(otra.exec(sql)).rejects.toThrow(/combinar a mano/);
  });
  it("Storage: el token OAuth no ve ni sube archivos; la sesión normal sí", async () => {
    expect(await rows(db, oauth(I.a), "select id from storage.objects")).toEqual([]);
    await expect(rows(db, oauth(I.a), "insert into storage.objects (bucket_id, name, owner) values ('fotos', 'x.jpg', $1)", [I.a])).rejects.toThrow(/row-level security/);
    expect(await rows(db, sesion(I.a), "select id from storage.objects")).toHaveLength(1);
  });
  it("auditoría de solo lectura: se ejecuta y devuelve el informe", async () => {
    const sql = readFileSync("docs/mcp/auditoria-seguridad.sql", "utf8");
    const r = await db.query<{ auditoria: string }>(sql);
    const j = JSON.parse(r.rows[0].auditoria);
    expect(j.funciones.find((f: { firma: string }) => f.firma === "get_acwr(uuid)").security_definer).toBe(true);
    expect(j.tablas.every((t: { rls: boolean }) => t.rls)).toBe(true);
    expect(j.authenticator_config).toContain("pgrst.db_pre_request=public.mcp_pre_request");
  });
});
