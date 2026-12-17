import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDS, TOKENS, req, params } from "../helpers/setup";
import { cfgDe, conectar, createMcpWorld, SITE, type McpWorld } from "../helpers/mcpWorld";
import { sha256hex } from "@/lib/mcp/oauth/util";

/**
 * Credenciales del MCP fuera del MCP: ninguna ruta de la app las acepta
 * (ni siquiera se envían a Supabase Auth). Y las rutas de «Conectar con IA»
 * y del entrenador, con el piloto y sin él.
 */
vi.mock("@/lib/admin", () => ({ isAdmin: (e: string | null | undefined) => (e ?? "").toLowerCase() === "coach@example.test" }));
let w: McpWorld;
vi.mock("@/lib/supabase/admin", () => ({ createServiceClient: () => w.world, createAnonServerClient: () => w.world, createUserClient: () => w.world }));

const estadisticas = await import("@/app/api/me/estadisticas/route");
const cliente = await import("@/app/api/admin/antifragil/[userId]/route");
const sesion = await import("@/app/api/admin/antifragil/[userId]/sesiones/[sesionId]/route");
const conexiones = await import("@/app/api/oauth/conexiones/route");
const acceso = await import("@/app/api/admin/antifragil/[userId]/mcp-acceso/route");
const importacion = await import("@/app/api/oauth/importar/route");
const solicitud = await import("@/app/api/oauth/solicitud/route");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (h: any, ...a: unknown[]) => h(...a) as Promise<Response>;
const ENV = { MCP_ENABLED: "true", NEXT_PUBLIC_SITE_URL: SITE, MCP_PILOT_USER_IDS: IDS.clientA };
const on = (over: Record<string, string> = {}) => Object.entries({ ...ENV, ...over }).forEach(([k, v]) => vi.stubEnv(k, v));

let tok: { access: string; refresh: string };

beforeEach(async () => {
  vi.stubEnv("MCP_ENABLED", "");
  w = await createMcpWorld();
  await w.store.habilitar(IDS.clientA, 30, null);
  tok = await conectar(cfgDe({ MCP_PILOT_USER_IDS: IDS.clientA }), w.store, IDS.clientA);
  w.world.calls.length = 0;
}, 60_000);
afterEach(() => vi.unstubAllEnvs());

describe("credenciales del MCP en las rutas de la app", () => {
  it("rutas del cliente, del entrenador y de conexiones → 401, sin llegar a Supabase", async () => {
    on();
    for (const t of [tok.access, tok.refresh]) {
      expect((await call(estadisticas.GET, req("/x", { token: t }))).status).toBe(401);
      expect((await call(cliente.GET, req("/x", { token: t }), params({ userId: IDS.clientA }))).status).toBe(401);
      expect((await call(conexiones.GET, req("/x", { token: t }))).status).toBe(401);
      expect((await call(conexiones.DELETE, req("/x", { method: "DELETE", token: t }))).status).toBe(401);
    }
    expect(w.world.calls).toEqual([]);
  });
  it("ni siquiera un token con permiso de importación puede confirmar en la app", async () => {
    on({MCP_IMPORT_USER_IDS: IDS.clientA});
    const write = await conectar(cfgDe({MCP_PILOT_USER_IDS:IDS.clientA,MCP_IMPORT_USER_IDS:IDS.clientA}),w.store,IDS.clientA,undefined,"entrenos:leer entrenos:importar");
    w.world.calls.length=0;
    const url="/api/oauth/importar?id=51515151-5151-4515-8515-515151515151";
    expect((await call(importacion.GET,req(url,{token:write.access}))).status).toBe(401);
    expect((await call(importacion.POST,req(url,{method:"POST",token:write.access}))).status).toBe(401);
    expect(w.world.calls).toEqual([]);
    expect((await call(importacion.POST,req(url,{method:"POST",token:TOKENS.clientB}))).status).toBe(404);
  });
  it("no puede descartar un entreno en curso (acción destructiva)", async () => {
    const S = "51515151-5151-4515-8515-515151515151";
    w.world.table("sesiones").push({ id: S, user_id: IDS.clientA, entreno_id: null, origen: "admin", completada: false, fecha: "2026-12-01", created_at: new Date().toISOString() });
    const r = await call(sesion.DELETE, req("/x", { method: "DELETE", token: tok.access }), params({ userId: IDS.clientA, sesionId: S }));
    expect(r.status).toBe(401);
    expect(w.world.table("sesiones").some((x) => x.id === S)).toBe(true);
  });
  it("la sesión normal de la app sigue funcionando", async () => {
    expect((await call(estadisticas.GET, req("/x", { token: TOKENS.clientA }))).status).toBe(200);
    expect((await call(cliente.GET, req("/x", { token: TOKENS.trainer }), params({ userId: IDS.clientA }))).status).toBe(200);
  });
});

describe("Perfil → Conectar con IA", () => {
  it("MCP apagado → 404 para todos (la sección no se pinta)", async () => {
    expect((await call(conexiones.GET, req("/x", { token: TOKENS.clientA }))).status).toBe(404);
  });
  it("solo la cuenta del piloto la ve; el resto (B, entrenador, otros) → 404", async () => {
    on();
    const a = await call(conexiones.GET, req("/x", { token: TOKENS.clientA }));
    expect(a.status).toBe(200);
    const j = await a.json();
    expect(j.url_mcp).toBe(`${SITE}/api/mcp`);
    expect(j.conexiones).toEqual([expect.objectContaining({ asistente: "Claude" })]);
    for (const t of [TOKENS.clientB, TOKENS.trainer, TOKENS.outsider]) expect((await call(conexiones.GET, req("/x", { token: t }))).status).toBe(404);
    // Aunque B tenga acceso habilitado en la base de datos, fuera del piloto no la ve.
    await w.store.habilitar(IDS.clientB, 30, null);
    expect((await call(conexiones.GET, req("/x", { token: TOKENS.clientB }))).status).toBe(404);
  });
  it("desconectar: solo conexiones propias; un id ajeno no hace nada", async () => {
    on({ MCP_PILOT_USER_IDS: `${IDS.clientA},${IDS.clientB}` });
    await w.store.habilitar(IDS.clientB, 30, null);
    const b = await conectar(cfgDe(), w.store, IDS.clientB);
    const [cb] = await w.store.conexiones(IDS.clientB);
    const r = await call(conexiones.DELETE, req(`/x?id=${cb.id}`, { method: "DELETE", token: TOKENS.clientA }));
    expect(await r.json()).toEqual({ revocadas: 0 });
    expect(await w.store.validar(sha256hex(b.access))).not.toBeNull();
    const todas = await call(conexiones.DELETE, req("/x", { method: "DELETE", token: TOKENS.clientA }));
    expect(await todas.json()).toEqual({ revocadas: 1 });
    expect(await w.store.validar(sha256hex(tok.access))).toBeNull();
    expect((await call(conexiones.DELETE, req("/x?id=no-uuid", { method: "DELETE", token: TOKENS.clientA }))).status).toBe(400);
  });
  it("la pantalla de autorización exige la sesión de la app (no vale el token del asistente)", async () => {
    on();
    expect((await call(solicitud.GET, req("/x?client_id=x"))).status).toBe(401);
    expect((await call(solicitud.GET, req("/x?client_id=x", { token: tok.access }))).status).toBe(401);
  });
});

describe("entrenador: habilitar y revocar", () => {
  const P = (userId: string) => params({ userId });
  it("habilitar solo con MCP activo y cliente en el piloto (B fuera → 409)", async () => {
    expect((await call(acceso.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias: 30 } }), P(IDS.clientA))).status).toBe(409);
    on();
    expect((await call(acceso.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias: 30 } }), P(IDS.clientB))).status).toBe(409);
    expect((await w.store.acceso(IDS.clientB)).existe).toBe(false);
    const ok = await call(acceso.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { dias: 30 } }), P(IDS.clientA));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ en_piloto: true, vigente: true });
  });
  it("un cliente no puede habilitarse ni revocar a otro", async () => {
    on();
    expect((await call(acceso.POST, req("/x", { method: "POST", token: TOKENS.clientA, body: { dias: 30 } }), P(IDS.clientA))).status).toBe(403);
    expect((await call(acceso.DELETE, req("/x", { method: "DELETE", token: TOKENS.clientB }), P(IDS.clientA))).status).toBe(403);
  });
  it("revocar corta todas las conexiones al momento (también con el MCP apagado)", async () => {
    const r = await call(acceso.DELETE, req("/x", { method: "DELETE", token: TOKENS.trainer }), P(IDS.clientA));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ vigente: false, acceso: { conexiones_activas: 0 } });
    expect(await w.store.conexiones(IDS.clientA)).toEqual([]);
    expect(await w.store.validar(sha256hex(tok.access))).toBeNull();
  });
  it("migración sin aplicar → 503 con aviso claro", async () => {
    w.world.rpcImpl = async () => Promise.reject(Object.assign(new Error("no existe"), { code: "PGRST202" }));
    const r = await call(acceso.GET, req("/x", { token: TOKENS.trainer }), P(IDS.clientA));
    expect(r.status).toBe(503);
  });
});
