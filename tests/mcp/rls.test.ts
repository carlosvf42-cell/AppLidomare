import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createPgSupabase, pgMcpData, PG_IDS as I, rows, sessionOf } from "../helpers/pgSupabase";

/**
 * Aislamiento en base de datos con las migraciones reales (PGlite).
 * Dos clientes ficticios; A habilitado para el cliente OAuth "cli-ok".
 */
const OK_CLIENT = "cli-ok";
const oauth = (sub: string, client_id = OK_CLIENT) => ({ sub, role: "authenticated", aud: "authenticated", client_id, session_id: sessionOf(sub) });
const sesion = (sub: string) => ({ sub, role: "authenticated", aud: "authenticated" });

let db: PGlite;
beforeAll(async () => {
  db = await createPgSupabase();
  await db.exec(`insert into public.mcp_access (user_id, enabled, allowed_client_ids) values ('${I.a}', true, array['${OK_CLIENT}'])`);
  await db.exec(`insert into public.mcp_access (user_id, enabled, allowed_client_ids) values ('${I.b}', false, array['${OK_CLIENT}'])`);
}, 60_000);

describe("MCP en base de datos: solo lectura y solo lo propio", () => {
  it("A (habilitado) lee SUS sesiones completadas, sin comentarios", async () => {
    const d = pgMcpData(db, oauth(I.a));
    expect(await d.accessOk()).toBe(true);
    const ses = await d.sesiones({ desde: null, hasta: null });
    expect(ses.map((s) => s.id).sort()).toEqual([I.sesA1, I.sesA2].sort()); // A3 no está completada; B1 es de B
    expect(JSON.stringify(ses)).not.toContain("COMENTARIO");
    const series = await d.series({ desde: null, hasta: null });
    expect(series.every((s) => [I.sesA1, I.sesA2].includes(s.sesion_id))).toBe(true);
    expect(series.map((s) => s.peso)).not.toContain(70); // serie no completada
    expect(series.map((s) => s.peso)).not.toContain(120); // de B
  });
  it("rango de fechas", async () => {
    const d = pgMcpData(db, oauth(I.a));
    expect((await d.sesiones({ desde: "2026-11-05", hasta: null })).map((s) => s.id)).toEqual([I.sesA2]);
  });
  it("B (no habilitado) no obtiene nada", async () => {
    const d = pgMcpData(db, oauth(I.b));
    expect(await d.accessOk()).toBe(false);
    expect(await d.series({ desde: null, hasta: null })).toEqual([]);
  });
  it("cliente OAuth no incluido en la lista del usuario → nada", async () => {
    const d = pgMcpData(db, oauth(I.a, "cli-otro"));
    expect(await d.accessOk()).toBe(false);
    expect(await d.sesiones({ desde: null, hasta: null })).toEqual([]);
  });
  it("token de sesión normal (sin client_id) no sirve para las funciones MCP", async () => {
    expect(await pgMcpData(db, sesion(I.a)).accessOk()).toBe(false);
  });
  it("anónimo: sin permiso de ejecución", async () => {
    await expect(rows(db, null, "select * from public.mcp_mis_series()")).rejects.toThrow(/permission denied/);
    await expect(rows(db, null, "select public.mcp_access_ok()")).rejects.toThrow(/permission denied/);
  });
  it("con el token OAuth NO se pueden leer tablas directamente (ni las propias, ni comentarios, ni salud)", async () => {
    for (const t of ["sesiones", "series_realizadas", "user_profiles", "wellness_entries", "entrenos_antifragil", "ejercicios"]) {
      expect(await rows(db, oauth(I.a), `select * from public.${t}`), t).toEqual([]);
    }
    expect(await rows(db, oauth(I.a), `select comentario from public.sesiones where user_id = $1`, [I.b])).toEqual([]);
  });
  it("con el token OAuth no se puede escribir nada", async () => {
    await expect(rows(db, oauth(I.a), `insert into public.sesiones (user_id, fecha, completada) values ($1, '2026-12-01', true)`, [I.a])).rejects.toThrow(/row-level security/);
    expect(await rows(db, oauth(I.a), `update public.sesiones set rpe = 1 where user_id = $1 returning id`, [I.a])).toEqual([]);
    expect(await rows(db, oauth(I.a), `delete from public.series_realizadas returning id`)).toEqual([]);
    const [{ n }] = await rows<{ n: number }>(db, sesion(I.a), "select count(*)::int as n from public.sesiones");
    expect(n).toBe(3); // nada cambió
  });
  it("notas del entrenador y tabla de accesos: inaccesibles con cualquier token de usuario", async () => {
    await expect(rows(db, oauth(I.a), "select * from public.notas_entrenador")).rejects.toThrow(/permission denied/);
    await expect(rows(db, sesion(I.a), "select * from public.notas_entrenador")).rejects.toThrow(/permission denied/);
    await expect(rows(db, oauth(I.a), "select * from public.mcp_access")).rejects.toThrow(/permission denied/);
    await expect(rows(db, oauth(I.a), "update public.mcp_access set enabled = true")).rejects.toThrow(/permission denied/);
  });
  it("la app normal no se ve afectada (sesión sin client_id lee y escribe lo suyo)", async () => {
    expect((await rows(db, sesion(I.a), "select id from public.sesiones")).length).toBe(3);
    expect((await rows(db, sesion(I.a), "update public.sesiones set rpe = rpe where id = $1 returning id", [I.sesA1])).length).toBe(1);
    expect((await rows(db, sesion(I.b), "select id from public.sesiones")).length).toBe(1);
  });
  it("las funciones no aceptan un usuario ajeno: no hay parámetro de usuario", async () => {
    await expect(rows(db, oauth(I.a), "select * from public.mcp_mis_series(p_user_id => $1)", [I.b])).rejects.toThrow();
  });
  it("revocar y caducar surte efecto inmediato", async () => {
    await db.exec(`update public.mcp_access set revoked_at = now() where user_id = '${I.a}'`);
    expect(await pgMcpData(db, oauth(I.a)).accessOk()).toBe(false);
    await db.exec(`update public.mcp_access set revoked_at = null, expires_at = now() - interval '1 minute' where user_id = '${I.a}'`);
    expect(await pgMcpData(db, oauth(I.a)).accessOk()).toBe(false);
    await db.exec(`update public.mcp_access set expires_at = null, scopes = array[]::text[] where user_id = '${I.a}'`);
    expect(await pgMcpData(db, oauth(I.a)).accessOk()).toBe(false);
    await db.exec(`update public.mcp_access set scopes = array['training:read'] where user_id = '${I.a}'`);
    expect(await pgMcpData(db, oauth(I.a)).accessOk()).toBe(true);
  });
  it("desconectar desde el perfil (revokeGrant borra la sesión) corta el acceso YA, aunque el JWT no haya caducado", async () => {
    expect(await pgMcpData(db, oauth(I.a)).accessOk()).toBe(true);
    // Token con una sesión inexistente o sin session_id: nunca.
    expect(await pgMcpData(db, { ...oauth(I.a), session_id: "00000000-0000-4000-8000-0000000000ff" }).accessOk()).toBe(false);
    expect(await pgMcpData(db, { ...oauth(I.a), session_id: "no-uuid" }).accessOk()).toBe(false);
    const { session_id: _omit, ...sinSesion } = oauth(I.a);
    void _omit;
    expect(await pgMcpData(db, sinSesion).accessOk()).toBe(false);
    // La sesión de B no vale para el sub de A.
    expect(await pgMcpData(db, { ...oauth(I.a), session_id: I.authB }).accessOk()).toBe(false);
    await db.exec(`update auth.sessions set not_after = now() - interval '1 second' where id = '${I.authA}'`);
    expect(await pgMcpData(db, oauth(I.a)).accessOk()).toBe(false);
    await db.exec(`delete from auth.sessions where id = '${I.authA}'`);
    expect(await pgMcpData(db, oauth(I.a)).accessOk()).toBe(false);
    await db.exec(`insert into auth.sessions (id, user_id) values ('${I.authA}', '${I.a}')`);
    expect(await pgMcpData(db, oauth(I.a)).accessOk()).toBe(true);
  });
  it("mcp_access no es legible ni editable con ninguna sesión (solo service role)", async () => {
    await expect(rows(db, sesion(I.a), "select * from public.mcp_access")).rejects.toThrow(/permission denied/);
    await expect(rows(db, sesion(I.b), `update public.mcp_access set enabled = true, allowed_client_ids = array['cli-x'] where user_id = '${I.b}'`)).rejects.toThrow(/permission denied/);
    await expect(rows(db, oauth(I.a), "select * from public.mcp_access")).rejects.toThrow(/permission denied/);
  });
});
