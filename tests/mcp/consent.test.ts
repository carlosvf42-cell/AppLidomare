import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorld, IDS, TOKENS, req } from "../helpers/setup";
import type { FakeSupabase } from "../helpers/fakeSupabase";
import { mcpConfig } from "@/lib/mcp/config";
import { decidir, evaluar, redirectPermitido, type Detalles } from "@/lib/mcp/consent";

/**
 * Consentimiento OAuth decidido en servidor. GoTrue se simula con un fetch
 * falso (mismas rutas que auth-js: /oauth/authorizations/{id}[/consent]).
 * Todo ficticio (example.test).
 */
vi.mock("@/lib/admin", () => ({ isAdmin: (e: string | null | undefined) => (e ?? "").toLowerCase() === "coach@example.test" }));
let world: FakeSupabase;
vi.mock("@/lib/supabase/admin", () => ({ createServiceClient: () => world, createAnonServerClient: () => world, createUserClient: () => world }));

const acceso = await import("@/app/api/oauth/acceso/route");
const autorizar = await import("@/app/api/oauth/autorizar/route");

const SUPA = "https://x.supabase.test";
const DCR = { MCP_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SITE_URL: "https://app.example.test", MCP_ALLOWED_REDIRECT_HOSTS: "chatgpt.example.test,claude.example.test" };
const AUTH_ID = "auth_123";

type Llamada = { url: string; method: string; body: unknown; auth: string | null };
let llamadas: Llamada[];
let solicitud: Record<string, unknown>;

function detalles(over: Partial<Detalles> = {}): Detalles {
  return {
    authorization_id: AUTH_ID,
    redirect_uri: "https://chatgpt.example.test/connector/oauth/callback",
    scope: "openid",
    client: { id: "dcr-client-1", name: "Asistente de prueba" },
    user: { id: IDS.clientA },
    ...over,
  };
}

const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const headers = new Headers(init?.headers);
  llamadas.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null, auth: headers.get("authorization") });
  if (url === `${SUPA}/auth/v1/oauth/authorizations/${AUTH_ID}`) return Response.json(solicitud);
  if (url === `${SUPA}/auth/v1/oauth/authorizations/${AUTH_ID}/consent`) {
    const action = (JSON.parse(String(init?.body)) as { action: string }).action;
    return Response.json({ redirect_url: `https://chatgpt.example.test/connector/oauth/callback?${action === "approve" ? "code=abc" : "error=access_denied"}&state=s` });
  }
  return Response.json({ error: "not found" }, { status: 404 });
});

const habilitar = (userId = IDS.clientA, ids: string[] = []) =>
  world.table("mcp_access").push({ user_id: userId, enabled: true, expires_at: null, revoked_at: null, allowed_client_ids: ids, updated_at: null });

beforeEach(() => {
  world = seedWorld();
  llamadas = [];
  solicitud = detalles() as unknown as Record<string, unknown>;
  Object.entries(DCR).forEach(([k, v]) => vi.stubEnv(k, v));
  vi.stubEnv("MCP_ALLOWED_CLIENT_IDS", "");
  vi.stubGlobal("fetch", fakeFetch);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (h: any, r: Request) => h(r) as Promise<Response>;
const post = (token: string | undefined, body: unknown) => call(autorizar.POST, req("/api/oauth/autorizar", { method: "POST", token, body }));
const get = (token: string | undefined, id = AUTH_ID) => call(acceso.GET, req(`/api/oauth/acceso?authorization_id=${id}`, { token }));
const consents = () => llamadas.filter((l) => l.url.endsWith("/consent"));

describe("redirectPermitido", () => {
  const H = ["chatgpt.example.test", "localhost:6274"];
  it("solo https a hosts exactos; http solo en localhost listado", () => {
    expect(redirectPermitido("https://chatgpt.example.test/cb", H)).toBe(true);
    expect(redirectPermitido("http://chatgpt.example.test/cb", H)).toBe(false);
    expect(redirectPermitido("https://chatgpt.example.test.evil.test/cb", H)).toBe(false);
    expect(redirectPermitido("https://evil.test/cb?x=https://chatgpt.example.test", H)).toBe(false);
    expect(redirectPermitido("https://user@chatgpt.example.test/cb", H)).toBe(false);
    expect(redirectPermitido("https://chatgpt.example.test:8443/cb", H)).toBe(false);
    expect(redirectPermitido("http://localhost:6274/cb", H)).toBe(true);
    expect(redirectPermitido("javascript:alert(1)", H)).toBe(false);
    expect(redirectPermitido("no es una url", H)).toBe(false);
  });
});

describe("evaluar", () => {
  const dcr = mcpConfig(DCR);
  const ok = { enabled: true, expires_at: null, revoked_at: null, allowed_client_ids: [], updated_at: null };
  it("DCR: exige retorno admitido y acceso vigente", () => {
    expect(evaluar(dcr, detalles(), ok)).toEqual({ permitido: true });
    expect(evaluar(dcr, detalles({ redirect_uri: "https://evil.test/cb" }), ok).permitido).toBe(false);
    expect(evaluar(dcr, detalles(), null).permitido).toBe(false);
    expect(evaluar(dcr, detalles(), { ...ok, revoked_at: "2026-01-01T00:00:00Z" }).permitido).toBe(false);
    expect(evaluar(dcr, detalles(), { ...ok, expires_at: "2000-01-01T00:00:00Z" }).permitido).toBe(false);
  });
  it("estático: si hay lista, el cliente debe estar en ella aunque el retorno sea válido", () => {
    const est = mcpConfig({ ...DCR, MCP_ALLOWED_CLIENT_IDS: "cli-ok" });
    expect(evaluar(est, detalles(), ok).permitido).toBe(false);
    expect(evaluar(est, detalles({ client: { id: "cli-ok", name: "x" }, redirect_uri: "https://otra.example.test/cb" }), ok).permitido).toBe(true);
  });
});

describe("GET /api/oauth/acceso", () => {
  it("sin sesión → 401; MCP apagado → 404 sin llamar a Auth", async () => {
    expect((await get(undefined)).status).toBe(401);
    vi.stubEnv("MCP_ENABLED", "");
    expect((await get(TOKENS.clientA)).status).toBe(404);
    expect(llamadas).toHaveLength(0);
  });
  it("id malformado → 400; solicitud de otra cuenta → 403", async () => {
    expect((await get(TOKENS.clientA, "../../admin")).status).toBe(400);
    expect((await get(TOKENS.clientB)).status).toBe(403);
  });
  it("usuario sin acceso → no-permitido; con acceso → pedir (con el token del usuario)", async () => {
    expect(await (await get(TOKENS.clientA)).json()).toMatchObject({ estado: "no-permitido" });
    habilitar();
    expect(await (await get(TOKENS.clientA)).json()).toEqual({
      estado: "pedir",
      cliente: "Asistente de prueba",
      redirect_uri: "https://chatgpt.example.test/connector/oauth/callback",
      scope: "openid",
    });
    expect(llamadas.every((l) => l.auth === `Bearer ${TOKENS.clientA}`)).toBe(true);
  });
  it("consentimiento previo → redirigir", async () => {
    solicitud = { redirect_url: "https://chatgpt.example.test/connector/oauth/callback?code=x" };
    expect(await (await get(TOKENS.clientA)).json()).toEqual({ estado: "redirigir", redirect_url: "https://chatgpt.example.test/connector/oauth/callback?code=x" });
  });
});

describe("POST /api/oauth/autorizar", () => {
  it("aprobar con acceso vigente: vincula el client_id SOLO a ese usuario y aprueba", async () => {
    habilitar(IDS.clientA, ["previo"]);
    habilitar(IDS.clientB, []);
    const r = await post(TOKENS.clientA, { authorization_id: AUTH_ID, decision: "aprobar" });
    expect(r.status).toBe(200);
    expect((await r.json()).redirect_url).toContain("code=abc");
    expect(consents()).toHaveLength(1);
    expect(consents()[0].body).toEqual({ action: "approve" });
    const filas = world.table("mcp_access");
    expect(filas.find((f) => f.user_id === IDS.clientA)?.allowed_client_ids).toEqual(["previo", "dcr-client-1"]);
    expect(filas.find((f) => f.user_id === IDS.clientB)?.allowed_client_ids).toEqual([]);
  });
  it("sin acceso, revocado o retorno ajeno → 403 y NUNCA se aprueba en Auth", async () => {
    expect((await post(TOKENS.clientA, { authorization_id: AUTH_ID, decision: "aprobar" })).status).toBe(403);
    habilitar();
    world.table("mcp_access")[0].revoked_at = "2026-01-01T00:00:00Z";
    expect((await post(TOKENS.clientA, { authorization_id: AUTH_ID, decision: "aprobar" })).status).toBe(403);
    world.table("mcp_access")[0].revoked_at = null;
    solicitud = detalles({ redirect_uri: "https://atacante.example.test/cb" }) as unknown as Record<string, unknown>;
    expect((await post(TOKENS.clientA, { authorization_id: AUTH_ID, decision: "aprobar" })).status).toBe(403);
    expect(consents()).toHaveLength(0);
    expect(world.table("mcp_access")[0].allowed_client_ids).toEqual([]);
  });
  it("aprobar una solicitud de otra cuenta → 403", async () => {
    habilitar(IDS.clientB);
    expect((await post(TOKENS.clientB, { authorization_id: AUTH_ID, decision: "aprobar" })).status).toBe(403);
    expect(consents()).toHaveLength(0);
  });
  it("denegar siempre es posible y no toca mcp_access", async () => {
    const r = await post(TOKENS.clientA, { authorization_id: AUTH_ID, decision: "denegar" });
    expect(r.status).toBe(200);
    expect(consents()[0].body).toEqual({ action: "deny" });
    expect(world.table("mcp_access")).toHaveLength(0);
  });
  it("cuerpo inválido → 400; sin sesión → 401", async () => {
    expect((await post(TOKENS.clientA, { authorization_id: AUTH_ID, decision: "si" })).status).toBe(400);
    expect((await post(TOKENS.clientA, { decision: "aprobar" })).status).toBe(400);
    expect((await post(undefined, { authorization_id: AUTH_ID, decision: "aprobar" })).status).toBe(401);
  });
});

describe("decidir: un token de asistente no puede autorizar a otro asistente", () => {
  it("JWT con client_id → 403 sin llamar a Auth", async () => {
    const payload = Buffer.from(JSON.stringify({ sub: IDS.clientA, client_id: "dcr-client-1" })).toString("base64url");
    const r = await decidir({ cfg: mcpConfig(DCR), anonKey: "anon", userJwt: `x.${payload}.y`, userId: IDS.clientA, authorizationId: AUTH_ID, aprobar: true, admin: world as never, fetchImpl: fakeFetch as never });
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(llamadas).toHaveLength(0);
  });
});
