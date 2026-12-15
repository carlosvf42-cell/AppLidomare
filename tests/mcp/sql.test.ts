import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMcpDb, pgRpc, REVERSION } from "../helpers/pgMcp.mjs";
import { oauthStore, type OAuthStore } from "@/lib/mcp/oauth/store";
import { newSecret, pkceChallenge, sha256hex } from "@/lib/mcp/oauth/util";

/**
 * Migración del MCP sobre Postgres real (PGlite): permisos, código de un
 * solo uso con PKCE, rotación de refresh tokens, revocación, caducidad y
 * aislamiento entre usuarios. Usuarios ficticios A y B.
 */
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const RES = "https://app.example.test/api/mcp";
const CB = "https://claude.ai/api/mcp/auth_callback";

let db: PGlite;
let s: OAuthStore;

beforeEach(async () => {
  db = await createMcpDb([A, B]);
  s = oauthStore(pgRpc(db));
  await s.guardarCliente({ client_id: "lmcl_claude", tipo: "dcr", nombre: "Claude", redirect_uris: [CB] });
}, 60_000);

/** Recorrido completo hasta tener tokens. */
async function conectar(user = A, client = "lmcl_claude") {
  const verifier = newSecret("v");
  const code = newSecret("lmac_");
  expect(await s.crearCodigo({ codeHash: sha256hex(code), userId: user, clientId: client, redirectUri: CB, challenge: pkceChallenge(verifier), scope: "entrenos:leer", resource: RES, ttl: 300 })).toEqual({ ok: true });
  const access = newSecret("lmat_");
  const refresh = newSecret("lmrt_");
  const r = await s.canjearCodigo({ codeHash: sha256hex(code), clientId: client, redirectUri: CB, verifier, resource: RES, accessHash: sha256hex(access), refreshHash: sha256hex(refresh), accessTtl: 3600, refreshTtl: 86400 });
  expect(r.ok).toBe(true);
  return { access, refresh, code, verifier, conexion: r.conexion_id! };
}

const refrescar = (refresh: string, client = "lmcl_claude") => {
  const access = newSecret("lmat_");
  const nuevo = newSecret("lmrt_");
  return s.refrescar({ refreshHash: sha256hex(refresh), clientId: client, accessHash: sha256hex(access), nuevoRefreshHash: sha256hex(nuevo), accessTtl: 3600, refreshTtl: 86400 }).then((r) => ({ r, access, refresh: nuevo }));
};

describe("permisos", () => {
  it("anon y authenticated no pueden ejecutar ninguna función mcp_* ni leer el esquema", async () => {
    for (const role of ["anon", "authenticated"]) {
      await expect(pgRpc(db, role)("mcp_token_validar", { p_access_hash: "x".repeat(64) })).rejects.toThrow(/permission denied/);
      await expect(pgRpc(db, role)("mcp_acceso_habilitar", { p_user_id: A, p_dias: 30 })).rejects.toThrow(/permission denied/);
      await expect(
        db.transaction(async (tx) => {
          await tx.exec(`set local role ${role}`);
          await tx.query("select * from lidomare_mcp.tokens");
        })
      ).rejects.toThrow(/permission denied/);
    }
    const r = await db.query<{ n: number }>(
      `select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where ((n.nspname = 'public' and p.proname like 'mcp\\_%') or n.nspname = 'lidomare_mcp')
         and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or p.prosecdef)`
    );
    expect(r.rows[0].n).toBe(0);
  });
  it("RLS activada en todas las tablas y ninguna política", async () => {
    const r = await db.query<{ relname: string; relrowsecurity: boolean }>("select relname, relrowsecurity from pg_class where relnamespace = 'lidomare_mcp'::regnamespace and relkind = 'r'");
    expect(r.rows).toHaveLength(5);
    expect(r.rows.every((x) => x.relrowsecurity)).toBe(true);
    expect((await db.query("select 1 from pg_policies where schemaname = 'lidomare_mcp'")).rows).toHaveLength(0);
  });
  it("no se guarda ningún token ni código en claro", async () => {
    await s.habilitar(A, 30, null);
    const c = await conectar();
    const dump = JSON.stringify((await db.query("select * from lidomare_mcp.tokens")).rows) + JSON.stringify((await db.query("select * from lidomare_mcp.codigos")).rows);
    for (const secreto of [c.access, c.refresh, c.code, c.verifier]) expect(dump).not.toContain(secreto);
  });
});

describe("acceso", () => {
  it("sin acceso habilitado no se puede crear un código", async () => {
    const r = await s.crearCodigo({ codeHash: sha256hex("x"), userId: A, clientId: "lmcl_claude", redirectUri: CB, challenge: "a".repeat(43), scope: "s", resource: RES, ttl: 300 });
    expect(r).toEqual({ error: "sin_acceso" });
  });
  it("habilitar con caducidad; revocar corta conexiones y tokens", async () => {
    const e = await s.habilitar(A, 30, null);
    expect(e).toMatchObject({ existe: true, vigente: true, habilitado: true });
    const c = await conectar();
    expect(await s.validar(sha256hex(c.access))).toMatchObject({ user_id: A, client_id: "lmcl_claude" });
    const rev = await s.revocarAcceso(A);
    expect(rev).toMatchObject({ vigente: false, conexiones_activas: 0 });
    expect(await s.validar(sha256hex(c.access))).toBeNull();
    expect((await refrescar(c.refresh)).r).toEqual({ error: "invalid_grant" });
  });
  it("caducado: el token deja de valer aunque no haya expirado", async () => {
    await s.habilitar(A, 30, null);
    const c = await conectar();
    await db.query("update lidomare_mcp.accesos set expira_en = now() - interval '1 second' where user_id = $1", [A]);
    expect(await s.validar(sha256hex(c.access))).toBeNull();
  });
  it("días fuera de rango → error", async () => {
    await expect(s.habilitar(A, 0, null)).rejects.toThrow();
    await expect(s.habilitar(A, 366, null)).rejects.toThrow();
  });
});

describe("código de autorización", () => {
  beforeEach(async () => {
    await s.habilitar(A, 30, null);
  });
  it("redirect_uri que el cliente no registró → rechazado", async () => {
    const r = await s.crearCodigo({ codeHash: sha256hex("x"), userId: A, clientId: "lmcl_claude", redirectUri: "https://evil.example/cb", challenge: "a".repeat(43), scope: "s", resource: RES, ttl: 300 });
    expect(r).toEqual({ error: "cliente" });
  });
  it("PKCE incorrecto, otro cliente, otro retorno u otro recurso → rechazado y el código queda gastado", async () => {
    for (const malo of [{ verifier: newSecret("otro") }, { clientId: "lmcl_otro" }, { redirectUri: "https://claude.com/api/mcp/auth_callback" }, { resource: "https://otra.example/api/mcp" }]) {
      const verifier = newSecret("v");
      const code = newSecret("lmac_");
      await s.crearCodigo({ codeHash: sha256hex(code), userId: A, clientId: "lmcl_claude", redirectUri: CB, challenge: pkceChallenge(verifier), scope: "s", resource: RES, ttl: 300 });
      const base = { codeHash: sha256hex(code), clientId: "lmcl_claude", redirectUri: CB, verifier, resource: RES as string | null, accessHash: sha256hex(newSecret("a")), refreshHash: sha256hex(newSecret("r")), accessTtl: 3600, refreshTtl: 86400 };
      const r = await s.canjearCodigo({ ...base, ...malo });
      expect(r.error).toMatch(/invalid_grant|invalid_target/);
      // Ni siquiera con los datos correctos después.
      expect((await s.canjearCodigo({ ...base, accessHash: sha256hex(newSecret("a")), refreshHash: sha256hex(newSecret("r")) })).error).toBe("invalid_grant");
    }
  });
  it("un solo uso: reutilizarlo revoca la conexión creada", async () => {
    const c = await conectar();
    const again = await s.canjearCodigo({ codeHash: sha256hex(c.code), clientId: "lmcl_claude", redirectUri: CB, verifier: c.verifier, resource: RES, accessHash: sha256hex(newSecret("a")), refreshHash: sha256hex(newSecret("r")), accessTtl: 3600, refreshTtl: 86400 });
    expect(again).toEqual({ error: "invalid_grant" });
    expect(await s.validar(sha256hex(c.access))).toBeNull();
  });
  it("caducado → rechazado", async () => {
    const verifier = newSecret("v");
    const code = newSecret("lmac_");
    await s.crearCodigo({ codeHash: sha256hex(code), userId: A, clientId: "lmcl_claude", redirectUri: CB, challenge: pkceChallenge(verifier), scope: "s", resource: RES, ttl: 300 });
    await db.query("update lidomare_mcp.codigos set expira_en = now() - interval '1 second'");
    const r = await s.canjearCodigo({ codeHash: sha256hex(code), clientId: "lmcl_claude", redirectUri: CB, verifier, resource: null, accessHash: sha256hex("a"), refreshHash: sha256hex("r"), accessTtl: 3600, refreshTtl: 86400 });
    expect(r).toEqual({ error: "invalid_grant" });
  });
});

describe("tokens", () => {
  beforeEach(async () => {
    await s.habilitar(A, 30, null);
    await s.habilitar(B, 30, null);
  });
  it("el access token identifica SOLO a su usuario; el refresh no sirve como access", async () => {
    const a = await conectar(A);
    const b = await conectar(B);
    expect((await s.validar(sha256hex(a.access)))?.user_id).toBe(A);
    expect((await s.validar(sha256hex(b.access)))?.user_id).toBe(B);
    expect(await s.validar(sha256hex(a.refresh))).toBeNull();
    expect(await s.validar(sha256hex("lmat_inventado"))).toBeNull();
  });
  it("access caducado → no vale", async () => {
    const a = await conectar();
    await db.query("update lidomare_mcp.tokens set expira_en = now() - interval '1 second' where tipo = 'access'");
    expect(await s.validar(sha256hex(a.access))).toBeNull();
  });
  it("rotación: el refresh nuevo funciona; el viejo no; reutilizarlo fuera de gracia revoca la conexión", async () => {
    const a = await conectar();
    const r1 = await refrescar(a.refresh);
    expect(r1.r.ok).toBe(true);
    expect(await s.validar(sha256hex(r1.access))).not.toBeNull();
    // Reintento inmediato (gracia): rechazado sin revocar.
    expect((await refrescar(a.refresh)).r).toEqual({ error: "invalid_grant" });
    expect(await s.validar(sha256hex(r1.access))).not.toBeNull();
    // Reutilización tardía: posible robo → se revoca todo.
    await db.query("update lidomare_mcp.tokens set usado_en = now() - interval '10 minutes' where token_hash = $1", [sha256hex(a.refresh)]);
    expect((await refrescar(a.refresh)).r).toEqual({ error: "invalid_grant" });
    expect(await s.validar(sha256hex(r1.access))).toBeNull();
    expect((await refrescar(r1.refresh)).r).toEqual({ error: "invalid_grant" });
  });
  it("refresh de otro cliente → rechazado", async () => {
    const a = await conectar();
    expect((await refrescar(a.refresh, "lmcl_otro")).r).toEqual({ error: "invalid_grant" });
  });
  it("revocación RFC 7009: solo el cliente dueño del token puede revocarlo", async () => {
    const a = await conectar();
    await s.revocarToken(sha256hex(a.access), "lmcl_otro");
    expect(await s.validar(sha256hex(a.access))).not.toBeNull();
    await s.revocarToken(sha256hex(a.refresh), "lmcl_claude");
    expect(await s.validar(sha256hex(a.access))).toBeNull();
  });
});

describe("conexiones del propio usuario", () => {
  beforeEach(async () => {
    await s.habilitar(A, 30, null);
    await s.habilitar(B, 30, null);
  });
  it("lista solo las suyas y no puede revocar las de otro", async () => {
    const a = await conectar(A);
    const b = await conectar(B);
    const la = await s.conexiones(A);
    expect(la.map((c) => c.id)).toEqual([a.conexion]);
    expect(la[0]).toMatchObject({ nombre: "Claude", client_id: "lmcl_claude" });
    // A intenta revocar la conexión de B con su id: no pasa nada.
    expect(await s.revocarConexion(A, b.conexion)).toEqual({ revocadas: 0 });
    expect(await s.validar(sha256hex(b.access))).not.toBeNull();
    expect(await s.revocarConexion(A, a.conexion)).toEqual({ revocadas: 1 });
    expect(await s.validar(sha256hex(a.access))).toBeNull();
    expect(await s.conexiones(A)).toEqual([]);
  });
  it("revocar todas", async () => {
    const a1 = await conectar(A);
    const a2 = await conectar(A);
    expect(await s.revocarConexion(A, null)).toEqual({ revocadas: 2 });
    expect(await s.validar(sha256hex(a1.access))).toBeNull();
    expect(await s.validar(sha256hex(a2.access))).toBeNull();
  });
});

describe("reversión", () => {
  it("deja la base como estaba (sin esquema ni funciones mcp_*) y no toca auth.users", async () => {
    await db.exec(readFileSync(REVERSION, "utf8"));
    const f = await db.query("select 1 from pg_proc where proname like 'mcp\\_%'");
    expect(f.rows).toHaveLength(0);
    expect((await db.query("select 1 from pg_namespace where nspname = 'lidomare_mcp'")).rows).toHaveLength(0);
    expect((await db.query("select count(*)::int n from auth.users")).rows[0]).toEqual({ n: 2 });
  });
});
