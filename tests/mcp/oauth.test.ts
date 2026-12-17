import { beforeEach, describe, expect, it } from "vitest";
import { authorizationServerMetadata, mcpConfig, protectedResourceMetadata, type McpConfig } from "@/lib/mcp/config";
import { handleRegister, handleRevoke } from "@/lib/mcp/oauth/endpoints";
import { decidirSolicitud, verSolicitud } from "@/lib/mcp/oauth/usuario";
import { asistenteDeRetorno, newSecret, pkceChallenge, sha256hex } from "@/lib/mcp/oauth/util";
import { IDS } from "../helpers/setup";
import { cfgDe, CHATGPT_CB, CLAUDE_CB, conectar, createMcpWorld, form, registrar, RESOURCE, SITE, tokenReq, type McpWorld } from "../helpers/mcpWorld";

let w: McpWorld;
let cfg: McpConfig;

beforeEach(async () => {
  w = await createMcpWorld();
  cfg = cfgDe();
  await w.store.habilitar(IDS.clientA, 30, null);
}, 60_000);

const jpost = (body: unknown) => new Request(`${SITE}/api/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("configuración y metadatos", () => {
  it("desactivado salvo MCP_ENABLED=true, URL del sitio y piloto no vacío", () => {
    expect(mcpConfig({ NEXT_PUBLIC_SITE_URL: SITE, MCP_PILOT_USER_IDS: IDS.clientA }).enabled).toBe(false);
    expect(mcpConfig({ MCP_ENABLED: "true", NEXT_PUBLIC_SITE_URL: SITE }).enabled).toBe(false);
    expect(mcpConfig({ MCP_ENABLED: "true", NEXT_PUBLIC_SITE_URL: SITE, MCP_PILOT_USER_IDS: "no-es-un-uuid" }).enabled).toBe(false);
    expect(mcpConfig({ MCP_ENABLED: "true", NEXT_PUBLIC_SITE_URL: "http://evil.example", MCP_PILOT_USER_IDS: IDS.clientA }).enabled).toBe(false);
    expect(cfg.enabled).toBe(true);
  });
  it("RFC 9728: el recurso es exactamente <sitio>/api/mcp y su servidor de autorización es la propia app", () => {
    expect(protectedResourceMetadata(cfg)).toMatchObject({ resource: RESOURCE, authorization_servers: [SITE], scopes_supported: ["entrenos:leer", "offline_access"] });
  });
  it("RFC 8414: PKCE S256, clientes públicos, CIMD, iss en la respuesta y refresh", () => {
    expect(authorizationServerMetadata(cfg)).toMatchObject({
      issuer: SITE,
      authorization_endpoint: `${SITE}/oauth/authorize`,
      token_endpoint: `${SITE}/api/oauth/token`,
      registration_endpoint: `${SITE}/api/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
    expect(authorizationServerMetadata(cfgDe({ MCP_CIMD: "false" })).client_id_metadata_document_supported).toBe(false);
  });
});

describe("retornos admitidos", () => {
  it("solo los de Claude y ChatGPT (y localhost si se habilita)", () => {
    expect(asistenteDeRetorno(CLAUDE_CB, cfg)).toBe("Claude");
    expect(asistenteDeRetorno("https://claude.com/api/mcp/auth_callback", cfg)).toBe("Claude");
    expect(asistenteDeRetorno(CHATGPT_CB, cfg)).toBe("ChatGPT");
    expect(asistenteDeRetorno("https://chatgpt.com/connector/oauth/abc_123", cfg)).toBe("ChatGPT");
    for (const malo of [
      "https://claude.ai/otra/ruta",
      "https://claude.ai.evil.example/api/mcp/auth_callback",
      "http://claude.ai/api/mcp/auth_callback",
      "https://claude.ai:8443/api/mcp/auth_callback",
      "https://user@claude.ai/api/mcp/auth_callback",
      "https://claude.ai/api/mcp/auth_callback?x=1",
      "https://chatgpt.com/connector/oauth/../x",
      "http://localhost:6274/callback",
      "javascript:alert(1)",
    ]) {
      expect(asistenteDeRetorno(malo, cfg), malo).toBeNull();
    }
    expect(asistenteDeRetorno("http://localhost:6274/callback", cfgDe({ MCP_PERMITIR_LOCALHOST: "true" }))).toMatch(/local/);
  });
});

describe("registro dinámico (RFC 7591)", () => {
  it("Claude y ChatGPT se registran; cliente público", async () => {
    for (const cb of [CLAUDE_CB, CHATGPT_CB]) {
      const r = await handleRegister(jpost({ redirect_uris: [cb], client_name: "x", token_endpoint_auth_method: "client_secret_post" }), { cfg, store: w.store });
      expect(r.status).toBe(201);
      const j = await r.json();
      expect(j.client_id).toMatch(/^lmcl_/);
      expect(j.token_endpoint_auth_method).toBe("none");
      expect(j.client_secret).toBeUndefined();
    }
  });
  it("retorno ajeno, sin retornos, client_credentials o JSON roto → 400", async () => {
    for (const b of [{ redirect_uris: ["https://evil.example/cb"] }, { redirect_uris: [] }, {}, { redirect_uris: [CLAUDE_CB], grant_types: ["client_credentials"] }]) {
      expect((await handleRegister(jpost(b), { cfg, store: w.store })).status).toBe(400);
    }
    const roto = new Request(`${SITE}/x`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    expect((await handleRegister(roto, { cfg, store: w.store })).status).toBe(400);
  });
  it("MCP apagado → 404", async () => {
    expect((await handleRegister(jpost({ redirect_uris: [CLAUDE_CB] }), { cfg: { ...cfg, enabled: false }, store: w.store })).status).toBe(404);
  });
});

describe("solicitud de autorización", () => {
  const base = async (over: Record<string, string> = {}) => {
    const client_id = await registrar(cfg, w.store);
    return { response_type: "code", client_id, redirect_uri: CLAUDE_CB, code_challenge: pkceChallenge(newSecret("v")), code_challenge_method: "S256", state: "st-1", resource: RESOURCE, ...over };
  };
  const ver = (p: Record<string, string>, user = IDS.clientA, c = cfg) => verSolicitud(c, w.store, user, new URLSearchParams(p));

  it("válida → pantalla con el nombre VERIFICADO del asistente", async () => {
    const r = await ver(await base());
    expect(r.body).toEqual({ estado: "pedir", asistente: "Claude", retorno: "claude.ai" });
  });
  it("sin scope, ofrece importación al titular del piloto y exige optar explícitamente", async () => {
    const cfgImport = cfgDe({MCP_IMPORT_USER_IDS: IDS.clientA});
    const p = await base();
    expect((await ver(p,IDS.clientA,cfgImport)).body.opcion_importar).toBe(true);
    expect((await ver({...p,scope:"entrenos:leer"},IDS.clientA,cfgImport)).body.opcion_importar).toBeUndefined();
    expect((await decidirSolicitud(cfgImport,w.store,IDS.clientA,{...p,scope:"entrenos:leer",incluir_importacion:true,decision:"aprobar"})).status).toBe(403);
    const verifier=newSecret("v");
    const approved=await decidirSolicitud(cfgImport,w.store,IDS.clientA,{...p,code_challenge:pkceChallenge(verifier),incluir_importacion:true,decision:"aprobar"});
    const code=new URL(String(approved.body.redirect_url)).searchParams.get("code")!;
    expect((await tokenReq(cfgImport,w.store,{grant_type:"authorization_code",code,redirect_uri:CLAUDE_CB,code_verifier:verifier,client_id:p.client_id,resource:RESOURCE})).body.scope).toBe("entrenos:leer entrenos:importar");
  });
  it("cliente desconocido o retorno no registrado → error en pantalla, NUNCA redirección", async () => {
    for (const over of [{ client_id: "lmcl_inventado" }, { redirect_uri: "https://evil.example/cb" }, { redirect_uri: CHATGPT_CB }] as Record<string, string>[]) {
      const r = await ver(await base(over));
      expect(r.status).toBe(400);
      expect(r.body.redirect_url).toBeUndefined();
    }
  });
  it("sin PKCE, PKCE plain, response_type distinto u otro recurso → vuelve al asistente con error, state e iss", async () => {
    for (const [over, err] of [
      [{ code_challenge: "" }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ resource: "https://otra.example/api/mcp" }, "invalid_target"],
    ] as const) {
      const r = await ver(await base(over));
      expect(r.body.estado).toBe("redirigir");
      const u = new URL(String(r.body.redirect_url));
      expect(u.origin + u.pathname).toBe(CLAUDE_CB);
      expect(u.searchParams.get("error")).toBe(err);
      expect(u.searchParams.get("state")).toBe("st-1");
      expect(u.searchParams.get("iss")).toBe(SITE);
    }
  });
  it("usuario fuera del piloto o sin acceso → no permitido (y no puede aprobar)", async () => {
    const p = await base();
    const fuera = await ver(p, IDS.outsider);
    expect(fuera.body.estado).toBe("no-permitido");
    const sinAcceso = await ver(p, IDS.clientB); // B está en el piloto pero sin acceso habilitado
    expect(sinAcceso.body.estado).toBe("no-permitido");
    expect((await decidirSolicitud(cfg, w.store, IDS.clientB, { ...p, decision: "aprobar" })).status).toBe(403);
    expect((await decidirSolicitud(cfg, w.store, IDS.outsider, { ...p, decision: "aprobar" })).status).toBe(403);
  });
  it("denegar → access_denied con state e iss", async () => {
    const r = await decidirSolicitud(cfg, w.store, IDS.clientA, { ...(await base()), decision: "denegar" });
    const u = new URL(String(r.body.redirect_url));
    expect(u.searchParams.get("error")).toBe("access_denied");
    expect(u.searchParams.get("state")).toBe("st-1");
    expect(u.searchParams.get("code")).toBeNull();
  });
});

describe("endpoint de token", () => {
  async function codigo(redirect = CLAUDE_CB) {
    const client_id = await registrar(cfg, w.store, redirect);
    const verifier = newSecret("v");
    const d = await decidirSolicitud(cfg, w.store, IDS.clientA, { response_type: "code", client_id, redirect_uri: redirect, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256", decision: "aprobar" });
    return { client_id, verifier, code: new URL(String(d.body.redirect_url)).searchParams.get("code")! };
  }
  it("canje correcto (form-urlencoded) → Bearer, 1 h, refresh y no-store; tokens opacos, no JWT", async () => {
    const c = await codigo();
    const t = await tokenReq(cfg, w.store, { grant_type: "authorization_code", code: c.code, redirect_uri: CLAUDE_CB, code_verifier: c.verifier, client_id: c.client_id });
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "entrenos:leer" });
    expect(t.body.access_token).toMatch(/^lmat_[A-Za-z0-9_-]{43}$/);
    expect(t.body.refresh_token).toMatch(/^lmrt_[A-Za-z0-9_-]{43}$/);
    expect(t.body.access_token.split(".")).toHaveLength(1);
    expect(t.headers.get("cache-control")).toBe("no-store");
  });
  it("client_id por HTTP Basic (sin secreto) también vale", async () => {
    const c = await codigo();
    const basic = "Basic " + Buffer.from(`${encodeURIComponent(c.client_id)}:`).toString("base64");
    const t = await tokenReq(cfg, w.store, { grant_type: "authorization_code", code: c.code, redirect_uri: CLAUDE_CB, code_verifier: c.verifier }, { authorization: basic });
    expect(t.status).toBe(200);
  });
  it("verifier incorrecto, código ajeno, sin client_id o grant desconocido → error OAuth", async () => {
    const c = await codigo();
    expect((await tokenReq(cfg, w.store, { grant_type: "authorization_code", code: c.code, redirect_uri: CLAUDE_CB, code_verifier: newSecret("x"), client_id: c.client_id })).body.error).toBe("invalid_grant");
    // El código quedó gastado: ni con el verifier correcto.
    expect((await tokenReq(cfg, w.store, { grant_type: "authorization_code", code: c.code, redirect_uri: CLAUDE_CB, code_verifier: c.verifier, client_id: c.client_id })).body.error).toBe("invalid_grant");
    const s = await tokenReq(cfg, w.store, { grant_type: "authorization_code", code: "lmac_x", redirect_uri: CLAUDE_CB, code_verifier: c.verifier });
    expect([s.status, s.body.error]).toEqual([401, "invalid_client"]);
    expect((await tokenReq(cfg, w.store, { grant_type: "client_credentials", client_id: c.client_id })).body.error).toBe("unsupported_grant_type");
    expect((await tokenReq(cfg, w.store, { grant_type: "password", client_id: c.client_id, username: "a", password: "b" })).body.error).toBe("unsupported_grant_type");
  });
  it("renovación con rotación; errores de renovación siempre invalid_grant 400", async () => {
    const a = await conectar(cfg, w.store, IDS.clientA);
    const r1 = await tokenReq(cfg, w.store, { grant_type: "refresh_token", refresh_token: a.refresh, client_id: a.clientId });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).not.toBe(a.refresh);
    for (const p of [
      { grant_type: "refresh_token", refresh_token: a.refresh, client_id: a.clientId }, // ya rotado
      { grant_type: "refresh_token", refresh_token: "lmrt_inventado", client_id: a.clientId },
      { grant_type: "refresh_token", refresh_token: a.access, client_id: a.clientId }, // un access no sirve para renovar
      { grant_type: "refresh_token", refresh_token: r1.body.refresh_token, client_id: "lmcl_otro" },
    ]) {
      const r = await tokenReq(cfg, w.store, p);
      expect([r.status, r.body.error]).toEqual([400, "invalid_grant"]);
    }
  });
  it("parámetros repetidos o cuerpo JSON", async () => {
    const r = await tokenReq(cfg, w.store, {}, {});
    expect(r.status).toBe(401);
    const c = await codigo();
    const dup = new Request(`${SITE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form({ grant_type: "authorization_code", client_id: c.client_id }) + "&grant_type=refresh_token" });
    const { handleToken } = await import("@/lib/mcp/oauth/endpoints");
    expect((await handleToken(dup, { cfg, store: w.store })).status).toBe(400);
    const json = new Request(`${SITE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ grant_type: "authorization_code", code: c.code, redirect_uri: CLAUDE_CB, code_verifier: c.verifier, client_id: c.client_id }) });
    expect((await handleToken(json, { cfg, store: w.store })).status).toBe(200);
  });
});

describe("revocación (RFC 7009)", () => {
  it("revocar el refresh desconecta; siempre 200", async () => {
    const a = await conectar(cfg, w.store, IDS.clientA);
    const rev = (token: string) => handleRevoke(new Request(`${SITE}/api/oauth/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form({ token, client_id: a.clientId }) }), { cfg, store: w.store });
    expect((await rev("lmat_no_existe")).status).toBe(200);
    expect(await w.store.validar(sha256hex(a.access))).not.toBeNull();
    expect((await rev(a.refresh)).status).toBe(200);
    expect(await w.store.validar(sha256hex(a.access))).toBeNull();
  });
});

describe("CIMD (client_id por URL)", () => {
  const URL_CHATGPT = "https://chatgpt.com/oauth/abc/client.json";
  const doc = (over: Record<string, unknown> = {}) => ({ client_id: URL_CHATGPT, client_name: "ChatGPT", redirect_uris: [CHATGPT_CB], token_endpoint_auth_method: "none", ...over });
  const fake = (body: unknown, log: string[] = [], status = 200): typeof fetch =>
    (async (u: string | URL | Request, init?: RequestInit) => {
      log.push(`${String(u)} redirect=${init?.redirect}`);
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
  const pedir = (client_id: string, f: typeof fetch, c = cfg) =>
    verSolicitud(c, w.store, IDS.clientA, new URLSearchParams({ response_type: "code", client_id, redirect_uri: CHATGPT_CB, code_challenge: pkceChallenge(newSecret("v")), code_challenge_method: "S256" }), f);

  it("documento válido de un host admitido → pedir consentimiento; se descarga sin seguir redirecciones y se guarda", async () => {
    const log: string[] = [];
    const r = await pedir(URL_CHATGPT, fake(doc(), log));
    expect(r.body).toMatchObject({ estado: "pedir", asistente: "ChatGPT" });
    expect(log).toEqual([`${URL_CHATGPT} redirect=error`]);
    // Segunda vez: desde la caché, sin descargar.
    await pedir(URL_CHATGPT, fake(doc(), log));
    expect(log).toHaveLength(1);
  });
  it("host no admitido → no se descarga nada", async () => {
    const log: string[] = [];
    for (const id of ["https://evil.example/client.json", "https://127.0.0.1/client.json", "https://chatgpt.com.evil.example/c.json", "https://chatgpt.com:444/c.json", "https://chatgpt.com/"]) {
      const r = await pedir(id, fake(doc({ client_id: id }), log));
      expect(r.status, id).toBe(400);
    }
    expect(log).toEqual([]);
  });
  it("client_id distinto, retornos ajenos, error HTTP o CIMD desactivado → rechazado", async () => {
    expect((await pedir(URL_CHATGPT, fake(doc({ client_id: "https://chatgpt.com/otro.json" })))).status).toBe(400);
    expect((await pedir(URL_CHATGPT, fake(doc({ redirect_uris: ["https://evil.example/cb"] })))).status).toBe(400);
    expect((await pedir(URL_CHATGPT, fake(doc(), [], 404))).status).toBe(400);
    expect((await pedir(URL_CHATGPT, fake(doc()), cfgDe({ MCP_CIMD: "false" }))).status).toBe(400);
  });
  it("recorrido completo con CIMD: consentimiento, código y token", async () => {
    const verifier = newSecret("v");
    const d = await decidirSolicitud(cfg, w.store, IDS.clientA, { response_type: "code", client_id: URL_CHATGPT, redirect_uri: CHATGPT_CB, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256", resource: RESOURCE, decision: "aprobar" }, fake(doc()));
    const code = new URL(String(d.body.redirect_url)).searchParams.get("code")!;
    const t = await tokenReq(cfg, w.store, { grant_type: "authorization_code", code, redirect_uri: CHATGPT_CB, code_verifier: verifier, client_id: URL_CHATGPT, resource: RESOURCE });
    expect(t.status).toBe(200);
    expect((await w.store.conexiones(IDS.clientA))[0]).toMatchObject({ nombre: "ChatGPT", tipo: "cimd" });
  });
});
