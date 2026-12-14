import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorld, IDS, TOKENS, req, params } from "../helpers/setup";
import type { FakeSupabase } from "../helpers/fakeSupabase";

vi.mock("@/lib/admin", () => ({ isAdmin: (e: string | null | undefined) => (e ?? "").toLowerCase() === "coach@example.test" }));
let world: FakeSupabase;
vi.mock("@/lib/supabase/admin", () => ({ createServiceClient: () => world, createAnonServerClient: () => world }));

const users = await import("@/app/api/users/route");
const cliente = await import("@/app/api/admin/antifragil/[userId]/route");
const sesionPatch = await import("@/app/api/admin/antifragil/[userId]/sesiones/[sesionId]/route");
const entreno = await import("@/app/api/admin/antifragil/[userId]/entrenos/[entrenoId]/route");
const recientes = await import("@/app/api/admin/antifragil/sesiones-recientes/route");
const clientes = await import("@/app/api/admin/antifragil/clientes/route");

const E1 = "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1";
const S1 = "51515151-5151-4515-8515-515151515151";
const BF = "bf000000-0000-4000-8000-000000000001";
const EF = "ef000000-0000-4000-8000-000000000001";
const EF_AJENO = "ef000000-0000-4000-8000-0000000000ff";
const CAT = "ca000000-0000-4000-8000-000000000001";

beforeEach(() => {
  world = seedWorld();
  world.table("entrenos_antifragil").push({ id: E1, user_id: IDS.clientA, nombre: "Fuerza A", estado: "programado" });
  world.table("bloques_fuerza").push({ id: BF, entreno_id: E1, orden: 0 });
  world.table("ejercicios_fuerza").push({ id: EF, bloque_id: BF, orden: 0, ejercicio_id: CAT });
  world.table("sesiones").push({ id: S1, user_id: IDS.clientA, entreno_id: E1, origen: "admin", completada: false, fecha: "2026-12-01" });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (h: any, ...a: unknown[]) => h(...a) as Promise<Response>;

describe("autorización por rol (servidor)", () => {
  it("sin token 401; token inválido 401; cliente 403", async () => {
    expect((await call(users.GET, req("/api/users"))).status).toBe(401);
    expect((await call(users.GET, req("/api/users", { token: "caducado" }))).status).toBe(401);
    expect((await call(users.GET, req("/api/users", { token: TOKENS.clientA }))).status).toBe(403);
    expect((await call(cliente.GET, req("/x", { token: TOKENS.clientA }), params({ userId: IDS.clientB }))).status).toBe(403);
  });
  it("entrenador accede al detalle de un cliente Antifrágil", async () => {
    const r = await call(cliente.GET, req("/x", { token: TOKENS.trainer }), params({ userId: IDS.clientA }));
    expect(r.status).toBe(200);
    expect((await r.json()).user.id).toBe(IDS.clientA);
  });
  it("detalle de usuario NO Antifrágil o id no-uuid → 404 (no solo filtro visual)", async () => {
    expect((await call(cliente.GET, req("/x", { token: TOKENS.trainer }), params({ userId: IDS.outsider }))).status).toBe(404);
    expect((await call(cliente.GET, req("/x", { token: TOKENS.trainer }), params({ userId: "../../etc" }))).status).toBe(404);
  });
  it("sesiones recientes solo de clientes Antifrágil", async () => {
    world.table("sesiones").push(
      { id: "s-a", user_id: IDS.clientA, origen: "admin", completada: true, fecha: "2026-12-02", created_at: "1" },
      { id: "s-out", user_id: IDS.outsider, origen: "admin", completada: true, fecha: "2026-12-03", created_at: "2" }
    );
    const j = await (await call(recientes.GET, req("/x", { token: TOKENS.trainer }))).json();
    expect(j.sesiones.map((s: { id: string }) => s.id)).toEqual(["s-a"]);
  });
});

describe("PATCH /api/users (marca Antifrágil)", () => {
  const patch = (body: unknown, token = TOKENS.trainer) => call(users.PATCH, req("/api/users", { method: "PATCH", token, body }));
  it("rechaza ids arbitrarios / inexistentes / no uuid", async () => {
    expect((await patch({ id: "00000000-0000-4000-8000-000000000000", is_antifragil: true })).status).toBe(404);
    expect((await patch({ id: "x", is_antifragil: true })).status).toBe(400);
  });
  it("no marca a un entrenador como cliente", async () => {
    expect((await patch({ id: IDS.trainer, is_antifragil: true })).status).toBe(409);
  });
  it("marca idempotente a un usuario existente", async () => {
    expect((await patch({ id: IDS.outsider, is_antifragil: true })).status).toBe(200);
    expect((await patch({ id: IDS.outsider, is_antifragil: true })).status).toBe(200);
    expect(world.table("user_profiles").filter((p) => p.user_id === IDS.outsider)).toHaveLength(1);
  });
  it("DELETE no permite borrarse a sí mismo ni a otro entrenador", async () => {
    const del = (id: string) => call(users.DELETE, req("/api/users", { method: "DELETE", token: TOKENS.trainer, body: { id } }));
    expect((await del(IDS.trainer)).status).toBe(409);
  });
  it("DELETE no elimina accesos con histórico de entrenos", async () => {
    const del = (id: string) => call(users.DELETE, req("/api/users", { method: "DELETE", token: TOKENS.trainer, body: { id } }));
    expect((await del(IDS.clientA)).status).toBe(409); // tiene la sesión S1
    expect(world.users.some((u) => u.id === IDS.clientA)).toBe(true);
    expect((await del(IDS.outsider)).status).toBe(200);
  });
  it("GET /api/admin/antifragil/clientes solo devuelve clientes Antifrágil con su sesión activa", async () => {
    const r = await call(clientes.GET, req("/x", { token: TOKENS.trainer }));
    const j = await r.json();
    expect(j.clientes.map((c: { id: string }) => c.id).sort()).toEqual([IDS.clientA, IDS.clientB].sort());
    const a = j.clientes.find((c: { id: string }) => c.id === IDS.clientA);
    expect(a.sesion_activa).toMatchObject({ sesion_id: S1, entreno_id: E1 });
    expect((await call(clientes.GET, req("/x", { token: TOKENS.clientA }))).status).toBe(403);
  });
});

describe("guardado de sesión en vivo", () => {
  const save = (body: unknown, userId = IDS.clientA, token = TOKENS.trainer) =>
    call(sesionPatch.PATCH, req("/x", { method: "PATCH", token, body }), params({ userId, sesionId: S1 }));

  it("rechaza ejercicios ajenos al entreno", async () => {
    const r = await save({ series_fuerza: [{ ejercicio_fuerza_id: EF_AJENO, numero_serie: 1, peso: 50, repeticiones: 5, completada: true }] });
    expect(r.status).toBe(400);
    expect(world.table("series_realizadas")).toHaveLength(0);
  });
  it("sesión de otro cliente → 404", async () => {
    expect((await save({}, IDS.clientB)).status).toBe(404);
  });
  it("guarda solo series completadas, mapea catálogo y es idempotente ante reintento", async () => {
    const body = {
      rpe: 7,
      series_fuerza: [
        { ejercicio_fuerza_id: EF, numero_serie: 1, peso: 60, repeticiones: 8, completada: true },
        { ejercicio_fuerza_id: EF, numero_serie: 2, peso: 62.5, repeticiones: 6, completada: false },
      ],
      extra_column: "ignorada",
    };
    expect((await save(body)).status).toBe(200);
    const rows = world.table("series_realizadas");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sesion_id: S1, ejercicio_catalogo_id: CAT, peso: 60, repeticiones: 8, completada: true });
    expect(rows[0]).not.toHaveProperty("extra_column");
    // reintento tras respuesta perdida: no duplica
    const again = await save(body);
    expect((await again.json()).already).toBe(true);
    expect(world.table("series_realizadas")).toHaveLength(1);
  });
  it("red cortada a mitad del guardado: la sesión sigue abierta y el reintento guarda una sola vez", async () => {
    const body = { series_fuerza: [{ ejercicio_fuerza_id: EF, numero_serie: 1, peso: 60, repeticiones: 8, completada: true }] };
    world.failNext["series_realizadas"] = { message: "fetch failed" };
    const first = await save(body);
    expect(first.status).toBeGreaterThanOrEqual(500);
    expect(world.table("sesiones")[0].completada).toBe(false);
    expect((await save(body)).status).toBe(200);
    expect(world.table("series_realizadas")).toHaveLength(1);
    expect(world.table("sesiones")[0].completada).toBe(true);
  });
  it("detalle del cliente informa de la sesión abierta en servidor (otro dispositivo)", async () => {
    const r = await call(cliente.GET, req("/x", { token: TOKENS.trainer }), params({ userId: IDS.clientA }));
    expect((await r.json()).sesion_activa).toMatchObject({ sesion_id: S1, entreno_id: E1 });
    const b = await call(cliente.GET, req("/x", { token: TOKENS.trainer }), params({ userId: IDS.clientB }));
    expect((await b.json()).sesion_activa).toBeNull();
  });
  it("valores imposibles → 400", async () => {
    expect((await save({ series_fuerza: [{ ejercicio_fuerza_id: EF, numero_serie: 1, peso: -5, repeticiones: 3, completada: true }] })).status).toBe(400);
  });
});

describe("borrado de entrenos", () => {
  it("no borra un entreno con sesiones registradas (histórico)", async () => {
    world.table("sesiones")[0].completada = true;
    const r = await call(entreno.DELETE, req("/x", { method: "DELETE", token: TOKENS.trainer }), params({ userId: IDS.clientA, entrenoId: E1 }));
    expect(r.status).toBe(409);
    expect(world.table("entrenos_antifragil")).toHaveLength(1);
  });
});
