import { beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import type { PGlite } from "@electric-sql/pglite";
import { mcpConfig, protectedResourceMetadata, type McpConfig } from "@/lib/mcp/config";
import { handleMcp, type McpDeps } from "@/lib/mcp/server";
import { verifyAccessToken } from "@/lib/mcp/token";
import { TOOLS } from "@/lib/mcp/tools";
import { createPgSupabase, pgMcpData, PG_IDS as I, sessionOf } from "../helpers/pgSupabase";

/**
 * Recorrido completo: token firmado → verificación (iss/aud/exp/client_id)
 * → claims en Postgres → RLS + mcp_access → herramientas.
 * Clientes ficticios A (habilitado) y B (habilitado en BD pero solo para otro cliente OAuth).
 */
const SUPA = "https://proyecto-ficticio.supabase.test";
const ISS = `${SUPA}/auth/v1`;
const CLIENT = "cli-ok";

let db: PGlite;
let jwks: JWTVerifyGetKey;
let sign: (claims: Record<string, unknown>, opts?: { exp?: string | number; iss?: string; aud?: string; key?: "otra" }) => Promise<string>;
let cfg: McpConfig;

beforeAll(async () => {
  db = await createPgSupabase();
  await db.exec(`insert into public.mcp_access (user_id, enabled, allowed_client_ids) values ('${I.a}', true, array['${CLIENT}']), ('${I.b}', true, array['cli-otro'])`);
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const otra = await generateKeyPair("ES256");
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" }] });
  sign = async (claims, opts = {}) =>
    new SignJWT({ role: "authenticated", session_id: sessionOf(String(claims.sub)), ...claims })
      .setProtectedHeader({ alg: "ES256", kid: "k1" })
      .setIssuer(opts.iss ?? ISS)
      .setAudience(opts.aud ?? "authenticated")
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? "1h")
      .sign(opts.key === "otra" ? otra.privateKey : privateKey);
  cfg = mcpConfig({ MCP_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SITE_URL: "https://app.example.test", MCP_ALLOWED_CLIENT_IDS: `${CLIENT},cli-otro` });
}, 60_000);

function deps(over: Partial<McpDeps> = {}): McpDeps {
  return {
    cfg,
    verify: (t) => verifyAccessToken(t, cfg, jwks),
    confirmSession: async () => true,
    // Los claims que llegan a Postgres son los del token verificado (como hace PostgREST).
    dataFor: (token) => pgMcpData(db, JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString())),
    ...over,
  };
}

let n = 0;
async function rpc(token: string | null, method: string, params?: unknown, d = deps(), headers: Record<string, string> = {}) {
  const res = await handleMcp(
    new Request("https://app.example.test/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, ...(params ? { params } : {}) }),
    }),
    d
  );
  const text = await res.text();
  return { status: res.status, www: res.headers.get("www-authenticate"), body: text ? JSON.parse(text) : null };
}
const call = (token: string, name: string, args: unknown = {}) => rpc(token, "tools/call", { name, arguments: args });

describe("autenticación del MCP", () => {
  it("anónimo → 401 con WWW-Authenticate apuntando a los metadatos del recurso", async () => {
    const r = await rpc(null, "initialize", { protocolVersion: "2025-06-18" });
    expect(r.status).toBe(401);
    expect(r.www).toContain(`resource_metadata="https://app.example.test/.well-known/oauth-protected-resource/api/mcp"`);
  });
  it("token caducado / firma ajena / emisor o audiencia incorrectos / basura → 401 invalid_token", async () => {
    const bad = [
      await sign({ sub: I.a, client_id: CLIENT }, { exp: Math.floor(Date.now() / 1000) - 120 }),
      await sign({ sub: I.a, client_id: CLIENT }, { key: "otra" }),
      await sign({ sub: I.a, client_id: CLIENT }, { iss: "https://otro.supabase.test/auth/v1" }),
      await sign({ sub: I.a, client_id: CLIENT }, { aud: "otra-cosa" }),
      "no.es.unjwt",
    ];
    for (const t of bad) {
      const r = await rpc(t, "tools/list");
      expect(r.status, t.slice(0, 20)).toBe(401);
      expect(r.www).toContain(`error="invalid_token"`);
    }
  });
  it("token de sesión normal de la app (sin client_id) → 401", async () => {
    expect((await rpc(await sign({ sub: I.a }), "tools/list")).status).toBe(401);
  });
  it("cliente OAuth fuera de la lista del servidor → 403", async () => {
    expect((await rpc(await sign({ sub: I.a, client_id: "cli-desconocido" }), "tools/list")).status).toBe(403);
  });
  it("sesión revocada en Supabase Auth → 401", async () => {
    const r = await rpc(await sign({ sub: I.a, client_id: CLIENT }), "tools/list", undefined, deps({ confirmSession: async () => false }));
    expect(r.status).toBe(401);
  });
  it("usuario sin acceso habilitado para ESTE cliente → 403 insufficient_scope", async () => {
    const r = await rpc(await sign({ sub: I.b, client_id: CLIENT }), "tools/list");
    expect(r.status).toBe(403);
    expect(r.www).toContain(`error="insufficient_scope"`);
  });
  it("MCP desactivado → 404 (también con token válido)", async () => {
    const off = { ...cfg, enabled: false };
    expect((await rpc(await sign({ sub: I.a, client_id: CLIENT }), "tools/list", undefined, deps({ cfg: off }))).status).toBe(404);
    expect(mcpConfig({ NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SITE_URL: "https://x.test" }).enabled).toBe(false);
  });
  it("Origin de navegador no permitido → 403; límite de peticiones → 429", async () => {
    const t = await sign({ sub: I.a, client_id: CLIENT });
    expect((await rpc(t, "ping", undefined, deps(), { origin: "https://evil.example" })).status).toBe(403);
    expect((await rpc(t, "ping", undefined, deps({ rateLimit: () => false }))).status).toBe(429);
  });
});

describe("protocolo", () => {
  it("initialize, ping, notificaciones (202) y GET (405)", async () => {
    const t = await sign({ sub: I.a, client_id: CLIENT });
    const init = await rpc(t, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    expect(init.body.result.protocolVersion).toBe("2025-06-18");
    expect(init.body.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect((await rpc(t, "ping")).body.result).toEqual({});
    const notif = await handleMcp(new Request("https://app.example.test/api/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${t}` }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }), deps());
    expect(notif.status).toBe(202);
    const get = await handleMcp(new Request("https://app.example.test/api/mcp", { headers: { authorization: `Bearer ${t}` } }), deps());
    expect(get.status).toBe(405);
    expect((await rpc(t, "resources/list")).body.error.code).toBe(-32601);
  });
  it("tools/list: solo lectura, sin parámetros de identidad, additionalProperties=false", async () => {
    const r = await rpc(await sign({ sub: I.a, client_id: CLIENT }), "tools/list");
    expect(r.body.result.tools.map((x: { name: string }) => x.name)).toEqual(TOOLS.map((x) => x.name));
    for (const tool of r.body.result.tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(Object.keys(tool.inputSchema.properties).some((k) => /user|email|id_usuario|cliente/i.test(k))).toBe(false);
    }
  });
});

describe("herramientas con datos ficticios (aislamiento por token)", () => {
  it("A ve sus sesiones y récords; nunca datos de B, comentarios ni notas", async () => {
    const t = await sign({ sub: I.a, client_id: CLIENT });
    const ses = await call(t, "listar_sesiones");
    expect(ses.body.result.isError).toBe(false);
    expect(ses.body.result.structuredContent.total_en_rango).toBe(2);
    const prs = await call(t, "records_personales", { ejercicio: "press" });
    const press = prs.body.result.structuredContent.records[0];
    expect(press.mejor_peso).toEqual({ peso: 65, reps: 6, fecha: "2026-11-09" });
    expect(press.rm_estimado.estimado).toBe(true);
    const all = JSON.stringify([ses.body, prs.body]);
    for (const secreto of ["120", "COMENTARIO", "NOTA-PRIVADA", "cliente.b@", I.b]) expect(all).not.toContain(secreto);
  });
  it("pedir datos de otro usuario por parámetro → -32602 (parámetro no admitido)", async () => {
    const t = await sign({ sub: I.a, client_id: CLIENT });
    for (const extra of [{ user_id: I.b }, { email: "cliente.b@example.test" }, { sub: I.b }]) {
      const r = await call(t, "listar_sesiones", extra);
      expect(r.body.error.code).toBe(-32602);
    }
  });
  it("B con su propio token y cliente solo ve lo suyo", async () => {
    // B con token propio y cliente permitido para B: solo ve lo de B.
    const tb = await sign({ sub: I.b, client_id: "cli-otro" });
    const r = await call(tb, "records_personales");
    expect(r.body.result.structuredContent.records[0].mejor_peso.peso).toBe(120);
    expect(JSON.stringify(r.body)).not.toContain("COMENTARIO");
  });
  it("volumen, progreso y búsqueda por rango y ejercicio", async () => {
    const t = await sign({ sub: I.a, client_id: CLIENT });
    const v = (await call(t, "volumen", { agrupar: "mes" })).body.result.structuredContent;
    expect(v.totales).toEqual({ sesiones: 2, series: 3, volumen_kg: 60 * 8 + 100 * 5 + 65 * 6 });
    const p = (await call(t, "progreso_ejercicio", { ejercicio: "Press banca", desde: "2026-11-01", hasta: "2026-11-30" })).body.result.structuredContent;
    expect(p.encontrado).toBe(true);
    expect(p.evolucion.map((x: { top_peso: number }) => x.top_peso)).toEqual([60, 65]);
    expect(JSON.stringify(p)).not.toContain("sesion_id");
    const b = (await call(t, "buscar_ejercicios", { texto: "sent" })).body.result.structuredContent;
    expect(b.ejercicios.map((e: { nombre: string }) => e.nombre)).toEqual(["Sentadilla"]);
    expect((await call(t, "volumen", { desde: "2026-12-01", hasta: "2026-11-01" })).body.error.code).toBe(-32602);
    expect((await call(t, "listar_sesiones", { limite: 1000 })).body.error.code).toBe(-32602);
  });
  it("no existe ninguna herramienta de escritura", async () => {
    const t = await sign({ sub: I.a, client_id: CLIENT });
    expect((await call(t, "crear_sesion", { fecha: "2026-12-01" })).body.error.code).toBe(-32602);
  });
});

describe("metadatos del recurso protegido (RFC 9728)", () => {
  it("apuntan al servidor de autorización de Supabase", () => {
    expect(protectedResourceMetadata(cfg)).toEqual({
      resource: "https://app.example.test/api/mcp",
      authorization_servers: [ISS],
      bearer_methods_supported: ["header"],
      resource_name: expect.any(String),
    });
  });
});

describe("modo registro dinámico (DCR): sin lista estática de clientes", () => {
  it("un client_id desconocido pasa la firma pero la BD lo rechaza; el vinculado al usuario funciona", async () => {
    const dcr = mcpConfig({ MCP_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SITE_URL: "https://app.example.test", MCP_ALLOWED_REDIRECT_HOSTS: "chatgpt.com,claude.ai" });
    expect(dcr.enabled).toBe(true);
    expect(dcr.allowedClientIds).toEqual([]);
    const d = deps({ cfg: dcr, verify: (t) => verifyAccessToken(t, dcr, jwks) });
    const ajeno = await rpc(await sign({ sub: I.a, client_id: "dcr-ajeno" }), "tools/list", undefined, d);
    expect(ajeno.status).toBe(403);
    expect(ajeno.www).toContain(`error="insufficient_scope"`);
    // El cliente de B (cli-otro) no sirve con la cuenta de A, ni el de A con la de B.
    expect((await rpc(await sign({ sub: I.a, client_id: "cli-otro" }), "tools/list", undefined, d)).status).toBe(403);
    expect((await rpc(await sign({ sub: I.b, client_id: CLIENT }), "tools/list", undefined, d)).status).toBe(403);
    expect((await rpc(await sign({ sub: I.a, client_id: CLIENT }), "tools/list", undefined, d)).status).toBe(200);
  });
});
