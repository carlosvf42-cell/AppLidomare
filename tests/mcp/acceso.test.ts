import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorld, IDS, TOKENS, req, params } from "../helpers/setup";
import type { FakeSupabase } from "../helpers/fakeSupabase";

vi.mock("@/lib/admin", () => ({ isAdmin: (e: string | null | undefined) => (e ?? "").toLowerCase() === "coach@example.test" }));
let world: FakeSupabase;
vi.mock("@/lib/supabase/admin", () => ({ createServiceClient: () => world, createAnonServerClient: () => world, createUserClient: () => world }));

const route = await import("@/app/api/admin/antifragil/[userId]/mcp-acceso/route");
const estado = await import("@/app/api/oauth/estado/route");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (h: any, ...a: unknown[]) => h(...a) as Promise<Response>;
const ON = { MCP_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.test", NEXT_PUBLIC_SITE_URL: "https://app.example.test", MCP_ALLOWED_CLIENT_IDS: "cli-ok" };
const on = () => Object.entries(ON).forEach(([k, v]) => vi.stubEnv(k, v));

beforeEach(() => {
  world = seedWorld();
  vi.stubEnv("MCP_ENABLED", "");
});
afterEach(() => vi.unstubAllEnvs());

const P = (userId = IDS.clientA) => params({ userId });

describe("gestión del acceso MCP por cliente", () => {
  it("MCP apagado: no se puede habilitar (409) y no se crea nada", async () => {
    const r = await call(route.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias: 90 } }), P());
    expect(r.status).toBe(409);
    expect(world.table("mcp_access")).toHaveLength(0);
  });
  it("MCP activo: el entrenador habilita con caducidad, scope y clientes del servidor", async () => {
    on();
    const r = await call(route.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias: 30 } }), P());
    expect(r.status).toBe(200);
    const row = world.table("mcp_access")[0];
    expect(row).toMatchObject({ user_id: IDS.clientA, enabled: true, scopes: ["training:read"], allowed_client_ids: ["cli-ok"], revoked_at: null });
    const dias = (new Date(row.expires_at as string).getTime() - Date.now()) / 86_400_000;
    expect(dias).toBeGreaterThan(29.9);
    expect(dias).toBeLessThanOrEqual(30);
    expect((await r.json()).vigente).toBe(true);
  });
  it("revocar funciona SIEMPRE (también con el MCP apagado)", async () => {
    world.table("mcp_access").push({ user_id: IDS.clientA, enabled: true, expires_at: null, revoked_at: null, allowed_client_ids: ["cli-ok"] });
    const r = await call(route.DELETE, req("/x", { method: "DELETE", token: TOKENS.trainer }), P());
    expect(r.status).toBe(200);
    expect(world.table("mcp_access")[0]).toMatchObject({ enabled: false });
    expect(world.table("mcp_access")[0].revoked_at).toBeTruthy();
    expect((await r.json()).vigente).toBe(false);
  });
  it("un cliente no puede habilitarse ni revocar a nadie; usuario no Antifrágil → 404", async () => {
    on();
    expect((await call(route.POST, req("/x", { method: "POST", token: TOKENS.clientA, body: { dias: 30 } }), P())).status).toBe(403);
    expect((await call(route.DELETE, req("/x", { method: "DELETE", token: TOKENS.clientA }), P(IDS.clientB))).status).toBe(403);
    expect((await call(route.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias: 30 } }), P(IDS.outsider))).status).toBe(404);
    expect(world.table("mcp_access")).toHaveLength(0);
  });
  it("días fuera de rango → 400; tabla sin migrar → 503", async () => {
    on();
    for (const dias of [0, 366, 1.5, "90"]) {
      expect((await call(route.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias } }), P())).status).toBe(400);
    }
    world.failNext["mcp_access"] = { message: "relation mcp_access does not exist", code: "42P01" };
    expect((await call(route.GET, req("/x", { token: TOKENS.trainer }), P())).status).toBe(503);
  });
  it("modo DCR (solo hosts de retorno): habilita sin lista estática y conserva los asistentes ya aprobados", async () => {
    on();
    vi.stubEnv("MCP_ALLOWED_CLIENT_IDS", "");
    vi.stubEnv("MCP_ALLOWED_REDIRECT_HOSTS", "chatgpt.example.test");
    world.table("mcp_access").push({ user_id: IDS.clientA, enabled: true, expires_at: null, revoked_at: null, allowed_client_ids: ["dcr-1"] });
    const r = await call(route.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias: 90 } }), P());
    expect(r.status).toBe(200);
    expect(world.table("mcp_access")[0]).toMatchObject({ enabled: true, allowed_client_ids: ["dcr-1"] });
    const b = await call(route.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias: 90 } }), P(IDS.clientB));
    expect(b.status).toBe(200);
    expect(world.table("mcp_access").find((f) => f.user_id === IDS.clientB)?.allowed_client_ids).toEqual([]);
  });
  it("revocar olvida los asistentes vinculados: al rehabilitar hay que aprobarlos de nuevo", async () => {
    on();
    vi.stubEnv("MCP_ALLOWED_CLIENT_IDS", "");
    vi.stubEnv("MCP_ALLOWED_REDIRECT_HOSTS", "chatgpt.example.test");
    world.table("mcp_access").push({ user_id: IDS.clientA, enabled: true, expires_at: null, revoked_at: null, allowed_client_ids: ["dcr-1"] });
    await call(route.DELETE, req("/x", { method: "DELETE", token: TOKENS.trainer }), P());
    expect(world.table("mcp_access")[0].allowed_client_ids).toEqual([]);
    await call(route.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias: 90 } }), P());
    expect(world.table("mcp_access")[0]).toMatchObject({ enabled: true, allowed_client_ids: [] });
  });
  it("/api/oauth/estado: requiere sesión y solo revela si está activo", async () => {
    expect((await call(estado.GET, req("/x"))).status).toBe(401);
    expect(await (await call(estado.GET, req("/x", { token: TOKENS.clientA }))).json()).toEqual({ enabled: false });
    on();
    expect(await (await call(estado.GET, req("/x", { token: TOKENS.clientA }))).json()).toEqual({ enabled: true });
  });
});
