import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorld, IDS, TOKENS, req, params } from "../helpers/setup";
import type { FakeSupabase } from "../helpers/fakeSupabase";

vi.mock("@/lib/admin", () => ({ isAdmin: (e: string | null | undefined) => (e ?? "").toLowerCase() === "coach@example.test" }));
let world: FakeSupabase;
vi.mock("@/lib/supabase/admin", () => ({ createServiceClient: () => world, createAnonServerClient: () => world }));

const users = await import("@/app/api/users/route");
const cliente = await import("@/app/api/admin/antifragil/[userId]/route");
const sesionPatch = await import("@/app/api/admin/antifragil/[userId]/sesiones/[sesionId]/route");
const sesionStart = await import("@/app/api/admin/antifragil/[userId]/sesiones/route");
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
  // Sesión abierta hace 10 minutos (p. ej. en otro dispositivo).
  world.table("sesiones").push({ id: S1, user_id: IDS.clientA, entreno_id: E1, origen: "admin", completada: false, fecha: "2026-12-01", created_at: haceMin(10) });
});

function haceMin(m: number) {
  return new Date(Date.now() - m * 60_000).toISOString();
}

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

describe("sesiones activas: sin falsos «Reanudar» y sin perder recuperaciones reales", () => {
  const E_OLD = "e2e2e2e2-e2e2-4e2e-8e2e-e2e2e2e2e2e2";
  const S_ORPHAN = "52525252-5252-4525-8525-525252525252";
  const detalle = async (userId = IDS.clientA) =>
    (await (await call(cliente.GET, req("/x", { token: TOKENS.trainer }), params({ userId }))).json()).sesion_activa;
  const panel = async () => {
    const j = await (await call(clientes.GET, req("/x", { token: TOKENS.trainer }))).json();
    return j.clientes.find((c: { id: string }) => c.id === IDS.clientA).sesion_activa;
  };

  it("una pendiente antigua (abandonada) no cuenta como activa ni se borra", async () => {
    world.table("sesiones").splice(0); // sin la abierta reciente
    world.table("entrenos_antifragil").push({ id: E_OLD, user_id: IDS.clientA, nombre: "Viejo", estado: "programado" });
    world.table("sesiones").push({ id: S_ORPHAN, user_id: IDS.clientA, entreno_id: E_OLD, origen: "admin", completada: false, fecha: "2026-10-01", created_at: "2026-10-01T09:00:00.000Z" });
    expect(await detalle()).toBeNull();
    expect(await panel()).toBeNull();
    expect(world.table("sesiones").find((r) => r.id === S_ORPHAN)).toBeTruthy();
  });

  it("al guardar el entreno, la ficha y el panel vuelven a «Entrenar»", async () => {
    expect(await panel()).toMatchObject({ sesion_id: S1 });
    const r = await call(sesionPatch.PATCH, req("/x", { method: "PATCH", token: TOKENS.trainer, body: { series_fuerza: [{ ejercicio_fuerza_id: EF, numero_serie: 1, peso: 60, repeticiones: 8, completada: true }] } }), params({ userId: IDS.clientA, sesionId: S1 }));
    expect(r.status).toBe(200);
    expect(await detalle()).toBeNull();
    expect(await panel()).toBeNull();
  });

  it("una pendiente de un entreno ya completado no reaparece", async () => {
    world.table("entrenos_antifragil")[0].estado = "completado";
    expect(await detalle()).toBeNull();
  });

  it("empezar un entreno reutiliza la sesión interrumpida reciente, pero no una abandonada hace semanas", async () => {
    const start = () => call(sesionStart.POST, req("/x", { method: "POST", token: TOKENS.trainer, body: { entreno_id: E1 } }), params({ userId: IDS.clientA }));
    expect((await (await start()).json()).id).toBe(S1);
    world.table("sesiones")[0].created_at = "2026-10-01T09:00:00.000Z";
    const nueva = (await (await start()).json()).id;
    expect(nueva).not.toBe(S1);
    expect(world.table("sesiones").map((r) => r.id)).toContain(S1); // la antigua se conserva intacta
    expect(world.table("sesiones").find((r) => r.id === S1)).toMatchObject({ completada: false, fecha: "2026-12-01" });
  });

  it("estado de una sesión (borrador): solo del propio cliente y del entrenador", async () => {
    const estado = (userId: string, token = TOKENS.trainer) => call(sesionPatch.GET, req(`/x?estado=1`, { token }), params({ userId, sesionId: S1 }));
    const ok = await estado(IDS.clientA);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ completada: false, entreno_id: E1 });
    expect((await estado(IDS.clientB)).status).toBe(404);
    expect((await estado(IDS.clientA, TOKENS.clientA)).status).toBe(403);
  });
});

describe("descartar un entreno sin terminar", () => {
  const S_DONE = "53535353-5353-4535-8535-535353535353";
  const E_VACIO = "e4e4e4e4-e4e4-4e4e-8e4e-e4e4e4e4e4e4";
  const S_VACIO = "54545454-5454-4545-8545-545454545454";
  const descartar = (sesionId: string, userId = IDS.clientA, token = TOKENS.trainer) =>
    call(sesionPatch.DELETE, req("/x", { method: "DELETE", token }), params({ userId, sesionId }));
  const detalle = async () =>
    (await (await call(cliente.GET, req("/x", { token: TOKENS.trainer }), params({ userId: IDS.clientA }))).json());

  it("elimina solo la sesión pendiente: deja de estar activa, no empieza otra y conserva lo guardado", async () => {
    world.table("sesiones").push({ id: S_DONE, user_id: IDS.clientA, entreno_id: E1, origen: "admin", completada: true, fecha: "2026-11-20", created_at: haceMin(60 * 24 * 10) });
    world.table("series_realizadas").push({ id: "sr-ok", sesion_id: S_DONE, ejercicio_catalogo_id: CAT, numero_serie: 1, peso: 60, repeticiones: 8, completada: true });
    expect((await detalle()).sesion_activa).toMatchObject({ sesion_id: S1 });
    const sesionesAntes = world.table("sesiones").length;

    const r = await descartar(S1);
    expect(r.status).toBe(200);
    expect((await detalle()).sesion_activa).toBeNull();
    expect(world.table("sesiones").map((s) => s.id)).toEqual([S_DONE]);
    expect(world.table("sesiones").length).toBe(sesionesAntes - 1); // no se crea ninguna nueva
    expect(world.table("series_realizadas").map((s) => s.id)).toEqual(["sr-ok"]);
    // El entreno con nombre y bloques se conserva.
    expect(world.table("entrenos_antifragil").find((e) => e.id === E1)).toBeTruthy();
  });

  it("borra los restos de un guardado a medias de esa sesión (y solo de esa)", async () => {
    world.table("series_realizadas").push(
      { id: "sr-parcial", sesion_id: S1, numero_serie: 1, peso: 50, repeticiones: 5, completada: true },
      { id: "sr-otra", sesion_id: "otra", numero_serie: 1, peso: 50, repeticiones: 5, completada: true }
    );
    expect((await descartar(S1)).status).toBe(200);
    expect(world.table("series_realizadas").map((s) => s.id)).toEqual(["sr-otra"]);
  });

  it("nunca descarta una sesión guardada", async () => {
    world.table("sesiones")[0].completada = true;
    const r = await descartar(S1);
    expect(r.status).toBe(409);
    expect(world.table("sesiones")).toHaveLength(1);
    expect(world.table("sesiones")[0]).toMatchObject({ id: S1, completada: true });
  });

  it("«Entrenar ahora» vacío y sin usar: el entreno fantasma también desaparece", async () => {
    world.table("entrenos_antifragil").push({ id: E_VACIO, user_id: IDS.clientA, nombre: null, estado: "programado" });
    world.table("sesiones").push({ id: S_VACIO, user_id: IDS.clientA, entreno_id: E_VACIO, origen: "admin", completada: false, fecha: "2026-12-01", created_at: haceMin(1) });
    const r = await descartar(S_VACIO);
    expect(r.status).toBe(200);
    expect((await r.json()).entreno_eliminado).toBe(true);
    expect(world.table("entrenos_antifragil").map((e) => e.id)).toEqual([E1]);
  });

  it("un entreno sin nombre pero con bloques añadidos se conserva", async () => {
    world.table("entrenos_antifragil").push({ id: E_VACIO, user_id: IDS.clientA, nombre: null, estado: "programado" });
    world.table("bloques_fuerza").push({ id: "bf-vacio", entreno_id: E_VACIO, orden: 0 });
    world.table("sesiones").push({ id: S_VACIO, user_id: IDS.clientA, entreno_id: E_VACIO, origen: "admin", completada: false, fecha: "2026-12-01", created_at: haceMin(1) });
    const r = await descartar(S_VACIO);
    expect((await r.json()).entreno_eliminado).toBe(false);
    expect(world.table("entrenos_antifragil").find((e) => e.id === E_VACIO)).toBeTruthy();
  });

  it("autorización: sin token 401, cliente 403, sesión de otro cliente 404, id no-uuid 404", async () => {
    expect((await call(sesionPatch.DELETE, req("/x", { method: "DELETE" }), params({ userId: IDS.clientA, sesionId: S1 }))).status).toBe(401);
    expect((await descartar(S1, IDS.clientA, TOKENS.clientA)).status).toBe(403);
    expect((await descartar(S1, IDS.clientB)).status).toBe(404);
    expect((await descartar("../x")).status).toBe(404);
    expect(world.table("sesiones")).toHaveLength(1);
  });
});
