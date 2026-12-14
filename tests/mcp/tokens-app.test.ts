import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorld, IDS, TOKENS, req, params } from "../helpers/setup";
import type { FakeSupabase } from "../helpers/fakeSupabase";

/**
 * Un token OAuth de asistente (lleva client_id) solo sirve para /api/mcp.
 * Las rutas de la app lo rechazan aunque GoTrue lo dé por válido: varias
 * usan service role y saltarían las barreras de la base de datos.
 */
vi.mock("@/lib/admin", () => ({ isAdmin: (e: string | null | undefined) => (e ?? "").toLowerCase() === "coach@example.test" }));
let world: FakeSupabase;
vi.mock("@/lib/supabase/admin", () => ({ createServiceClient: () => world, createAnonServerClient: () => world, createUserClient: () => world }));

const estadisticas = await import("@/app/api/me/estadisticas/route");
const cliente = await import("@/app/api/admin/antifragil/[userId]/route");
const estado = await import("@/app/api/oauth/estado/route");
const sesion = await import("@/app/api/admin/antifragil/[userId]/sesiones/[sesionId]/route");

const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const ASIS_A = jwt({ sub: IDS.clientA, role: "authenticated", client_id: "dcr-1", session_id: "s-1" });
const ASIS_TRAINER = jwt({ sub: IDS.trainer, role: "authenticated", client_id: "dcr-2", session_id: "s-2" });

beforeEach(() => {
  world = seedWorld();
  world.tokens.set(ASIS_A, IDS.clientA);
  world.tokens.set(ASIS_TRAINER, IDS.trainer);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (h: any, ...a: unknown[]) => h(...a) as Promise<Response>;

describe("tokens de asistente fuera del MCP", () => {
  it("rutas del cliente y del entrenador → 403 con token de asistente", async () => {
    expect((await call(estadisticas.GET, req("/x", { token: ASIS_A }))).status).toBe(403);
    expect((await call(estado.GET, req("/x", { token: ASIS_A }))).status).toBe(403);
    expect((await call(cliente.GET, req("/x", { token: ASIS_TRAINER }), params({ userId: IDS.clientA }))).status).toBe(403);
  });
  it("un asistente no puede descartar un entreno en curso (acción destructiva)", async () => {
    const S = "51515151-5151-4515-8515-515151515151";
    world.table("sesiones").push({ id: S, user_id: IDS.clientA, entreno_id: null, origen: "admin", completada: false, fecha: "2026-12-01", created_at: new Date().toISOString() });
    const r = await call(sesion.DELETE, req("/x", { method: "DELETE", token: ASIS_TRAINER }), params({ userId: IDS.clientA, sesionId: S }));
    expect(r.status).toBe(403);
    expect(world.table("sesiones").some((x) => x.id === S)).toBe(true);
    // Control: con la sesión normal del entrenador sí se descarta.
    const ok = await call(sesion.DELETE, req("/x", { method: "DELETE", token: TOKENS.trainer }), params({ userId: IDS.clientA, sesionId: S }));
    expect(ok.status).toBe(200);
    expect(world.table("sesiones").some((x) => x.id === S)).toBe(false);
  });
  it("la sesión normal de la app sigue funcionando", async () => {
    expect((await call(estado.GET, req("/x", { token: TOKENS.clientA }))).status).toBe(200);
    expect((await call(cliente.GET, req("/x", { token: TOKENS.trainer }), params({ userId: IDS.clientA }))).status).toBe(200);
  });
});
