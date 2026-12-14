import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorld, IDS, TOKENS, req, params } from "../helpers/setup";
import type { FakeSupabase } from "../helpers/fakeSupabase";

vi.mock("@/lib/admin", () => ({ isAdmin: (e: string | null | undefined) => (e ?? "").toLowerCase() === "coach@example.test" }));
let world: FakeSupabase;
vi.mock("@/lib/supabase/admin", () => ({ createServiceClient: () => world, createAnonServerClient: () => world, createUserClient: () => world }));

const stats = await import("@/app/api/admin/antifragil/[userId]/estadisticas/route");
const me = await import("@/app/api/me/estadisticas/route");
const hist = await import("@/app/api/admin/antifragil/[userId]/historial-ejercicios/route");
const repetir = await import("@/app/api/admin/antifragil/[userId]/sesiones/[sesionId]/repetir/route");
const sesion = await import("@/app/api/admin/antifragil/[userId]/sesiones/[sesionId]/route");
const notas = await import("@/app/api/admin/antifragil/[userId]/notas/route");

const CAT_PRESS = "ca000000-0000-4000-8000-000000000001";
const E_A = "e0000000-0000-4000-8000-00000000000a";
const S_A1 = "5a000000-0000-4000-8000-000000000001";
const S_A2 = "5a000000-0000-4000-8000-000000000002";
const S_B1 = "5b000000-0000-4000-8000-000000000001";
const BF = "bf000000-0000-4000-8000-00000000000a";

beforeEach(() => {
  world = seedWorld();
  world.table("ejercicios").push({ id: CAT_PRESS, nombre: "Press banca", grupo_muscular: "Pecho" });
  world.table("entrenos_antifragil").push({ id: E_A, user_id: IDS.clientA, nombre: "Torso", estado: "completado" });
  world.table("bloques_fuerza").push({ id: BF, entreno_id: E_A, orden: 0, nombre: null, nota_admin: null });
  world.table("ejercicios_fuerza").push({ id: "ef-a", bloque_id: BF, orden: 0, ejercicio_id: CAT_PRESS, nombre_ejercicio: "Press banca", series_objetivo: 3, reps_objetivo: 8 });
  world.table("sesiones").push(
    { id: S_A1, user_id: IDS.clientA, entreno_id: E_A, completada: true, origen: "admin", fecha: "2026-11-02", duracion_minutos: 60, rpe: 7 },
    { id: S_A2, user_id: IDS.clientA, entreno_id: E_A, completada: true, origen: "admin", fecha: "2026-11-09", duracion_minutos: 55, rpe: 8 },
    { id: S_B1, user_id: IDS.clientB, entreno_id: null, completada: true, origen: "usuario", fecha: "2026-11-10", duracion_minutos: 40, rpe: 6 }
  );
  world.table("series_realizadas").push(
    { id: "r1", sesion_id: S_A1, ejercicio_catalogo_id: CAT_PRESS, numero_serie: 1, peso: 60, repeticiones: 8, completada: true },
    { id: "r2", sesion_id: S_A2, ejercicio_catalogo_id: CAT_PRESS, numero_serie: 1, peso: 65, repeticiones: 6, completada: true },
    { id: "r3", sesion_id: S_A2, ejercicio_catalogo_id: CAT_PRESS, numero_serie: 2, peso: 70, repeticiones: 2, completada: false },
    { id: "rb", sesion_id: S_B1, ejercicio_catalogo_id: CAT_PRESS, numero_serie: 1, peso: 120, repeticiones: 3, completada: true }
  );
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (h: any, ...a: unknown[]) => h(...a) as Promise<Response>;

describe("estadísticas por cliente", () => {
  it("entrenador: PR y totales solo con datos reales del cliente pedido", async () => {
    const r = await call(stats.GET, req(`/x?ejercicio=${CAT_PRESS}`, { token: TOKENS.trainer }), params({ userId: IDS.clientA }));
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.totales).toEqual({ sesiones: 2, series: 2, volumen: 60 * 8 + 65 * 6 });
    expect(j.prs[0].mejor_peso).toEqual({ peso: 65, reps: 6, fecha: "2026-11-09" }); // la serie no completada (70) no cuenta; los 120 son de B
    expect(j.prs[0].rm_estimado.estimado).toBe(true);
    expect(j.evolucion.map((p: { top_peso: number }) => p.top_peso)).toEqual([60, 65]);
  });
  it("cliente pidiendo estadísticas de otro por la ruta de entrenador → 403; usuario no Antifrágil → 404", async () => {
    expect((await call(stats.GET, req("/x", { token: TOKENS.clientA }), params({ userId: IDS.clientB }))).status).toBe(403);
    expect((await call(stats.GET, req("/x", { token: TOKENS.trainer }), params({ userId: IDS.outsider }))).status).toBe(404);
  });
  it("/api/me/estadisticas usa el id del token e ignora ?user_id", async () => {
    const r = await call(me.GET, req(`/api/me/estadisticas?user_id=${IDS.clientB}`, { token: TOKENS.clientA }));
    const j = await r.json();
    expect(j.totales.sesiones).toBe(2);
    expect(j.prs[0].mejor_peso.peso).toBe(65);
    expect((await call(me.GET, req("/api/me/estadisticas"))).status).toBe(401);
  });
  it("rango de fechas inválido → 400", async () => {
    expect((await call(me.GET, req("/api/me/estadisticas?desde=2026-13-99", { token: TOKENS.clientA }))).status).toBe(400);
  });
});

describe("historial en vivo", () => {
  it("última sesión (excluyendo la actual) y PR, aislado por cliente", async () => {
    const r = await call(hist.GET, req(`/x?ids=${CAT_PRESS}&excluir=${S_A2}`, { token: TOKENS.trainer }), params({ userId: IDS.clientA }));
    const j = await r.json();
    expect(j.historial[CAT_PRESS].ultima).toEqual({ fecha: "2026-11-02", sesion_id: S_A1, series: [{ serie: 1, peso: 60, reps: 8 }] });
    expect(j.historial[CAT_PRESS].record).toEqual({ peso: 60, reps: 8, fecha: "2026-11-02" });
    const rb = await (await call(hist.GET, req(`/x?ids=${CAT_PRESS}`, { token: TOKENS.trainer }), params({ userId: IDS.clientB }))).json();
    expect(rb.historial[CAT_PRESS].record.peso).toBe(120);
  });
  it("ids no válidos → 400", async () => {
    expect((await call(hist.GET, req(`/x?ids=1;drop`, { token: TOKENS.trainer }), params({ userId: IDS.clientA }))).status).toBe(400);
  });
});

describe("duplicar sesión anterior", () => {
  it("crea entreno nuevo con la estructura, sin copiar series ni marcar nada completado", async () => {
    const seriesAntes = world.table("series_realizadas").length;
    const sesionesAntes = world.table("sesiones").length;
    const r = await call(repetir.POST, req("/x", { method: "POST", token: TOKENS.trainer }), params({ userId: IDS.clientA, sesionId: S_A2 }));
    expect(r.status).toBe(200);
    const j = await r.json();
    const nuevo = world.table("entrenos_antifragil").find((e) => e.id === j.entreno_id)!;
    expect(nuevo).toMatchObject({ user_id: IDS.clientA, estado: "programado", duplicado_de: E_A });
    const nb = world.table("bloques_fuerza").find((b) => b.entreno_id === j.entreno_id)!;
    expect(world.table("ejercicios_fuerza").filter((e) => e.bloque_id === nb.id)).toHaveLength(1);
    expect(world.table("series_realizadas")).toHaveLength(seriesAntes);
    expect(world.table("sesiones")).toHaveLength(sesionesAntes);
  });
  it("sesión de otro cliente por la URL de A → 404", async () => {
    expect((await call(repetir.POST, req("/x", { method: "POST", token: TOKENS.trainer }), params({ userId: IDS.clientA, sesionId: S_B1 }))).status).toBe(404);
  });
  it("precarga: solo series completadas de esa sesión", async () => {
    const j = await (await call(sesion.GET, req("/x", { token: TOKENS.trainer }), params({ userId: IDS.clientA, sesionId: S_A2 }))).json();
    expect(j).toEqual({ fecha: "2026-11-09", porEjercicio: { [CAT_PRESS]: [{ numero_serie: 1, peso: 65, repeticiones: 6 }] } });
  });
});

describe("notas privadas del entrenador", () => {
  const post = (userId: string, texto: unknown, token = TOKENS.trainer) =>
    call(notas.POST, req("/x", { method: "POST", token, body: { texto } }), params({ userId }));
  const list = (userId: string, token = TOKENS.trainer) => call(notas.GET, req("/x", { token }), params({ userId }));

  it("crear, listar aislado por cliente y borrar", async () => {
    expect((await post(IDS.clientA, "  Molestia hombro derecho  ")).status).toBe(200);
    const la = await (await list(IDS.clientA)).json();
    expect(la.notas.map((n: { texto: string }) => n.texto)).toEqual(["Molestia hombro derecho"]);
    expect((await (await list(IDS.clientB)).json()).notas).toEqual([]);
    const id = la.notas[0].id;
    // borrar con la URL de otro cliente no borra
    expect((await call(notas.DELETE, req(`/x?id=${id}`, { method: "DELETE", token: TOKENS.trainer }), params({ userId: IDS.clientB }))).status).toBe(404);
    expect((await call(notas.DELETE, req(`/x?id=${id}`, { method: "DELETE", token: TOKENS.trainer }), params({ userId: IDS.clientA }))).status).toBe(200);
  });
  it("un cliente no puede leer ni escribir notas (ni las suyas)", async () => {
    expect((await list(IDS.clientA, TOKENS.clientA)).status).toBe(403);
    expect((await post(IDS.clientA, "x", TOKENS.clientA)).status).toBe(403);
  });
  it("validación y migración pendiente → 503 explicativo", async () => {
    expect((await post(IDS.clientA, "")).status).toBe(400);
    world.failNext.notas_entrenador = { code: "PGRST205", message: "Could not find the table 'public.notas_entrenador'" };
    expect((await list(IDS.clientA)).status).toBe(503);
  });
});
