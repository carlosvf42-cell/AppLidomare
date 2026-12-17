import { beforeEach, describe, expect, it } from "vitest";
import { handleMcp, type McpDeps } from "@/lib/mcp/server";
import { serviceMcpData } from "@/lib/mcp/data";
import { TOOLS } from "@/lib/mcp/tools";
import type { McpConfig } from "@/lib/mcp/config";
import { IDS, TOKENS } from "../helpers/setup";
import { asClient, cfgDe, conectar, createMcpWorld, F, HOY, RESOURCE, SECRETOS, SITE, type McpWorld } from "../helpers/mcpWorld";

/**
 * /api/mcp con tokens emitidos por el flujo OAuth REAL (DCR → consentimiento
 * → código PKCE → token) sobre la migración real (PGlite) y datos ficticios.
 */
let w: McpWorld;
let cfg: McpConfig;
let A: { access: string; refresh: string; clientId: string };
let B: { access: string; refresh: string; clientId: string };

beforeEach(async () => {
  w = await createMcpWorld();
  cfg = cfgDe();
  await w.store.habilitar(IDS.clientA, 30, null);
  await w.store.habilitar(IDS.clientB, 30, null);
  A = await conectar(cfg, w.store, IDS.clientA);
  B = await conectar(cfg, w.store, IDS.clientB);
}, 60_000);

function deps(over: Partial<McpDeps> = {}): McpDeps {
  return {
    cfg,
    identify: (h) => w.store.validar(h),
    dataFor: (who) => serviceMcpData(asClient(w.world), who.user_id, { hoy: () => HOY }),
    ...over,
  };
}

let n = 0;
async function rpc(token: string | null, method: string, params?: unknown, d = deps(), headers: Record<string, string> = {}) {
  const res = await handleMcp(
    new Request(RESOURCE, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, ...(params ? { params } : {}) }),
    }),
    d
  );
  const text = await res.text();
  return { status: res.status, www: res.headers.get("www-authenticate"), body: text ? JSON.parse(text) : null };
}
const call = (token: string, name: string, args: unknown = {}, d = deps()) => rpc(token, "tools/call", { name, arguments: args }, d);
const sc = async (token: string, name: string, args: unknown = {}) => {
  const r = await call(token, name, args);
  expect(r.body.error, JSON.stringify(r.body.error)).toBeUndefined();
  expect(r.body.result.isError).toBe(false);
  return r.body.result.structuredContent;
};

describe("importación autorizada", () => {
  it("una autorización nueva con alcance explícito ofrece solo la preparación, no la confirmación", async () => {
    const cfgImport = cfgDe({ MCP_IMPORT_USER_IDS: IDS.clientA });
    const nuevo = await conectar(cfgImport, w.store, IDS.clientA, undefined, "entrenos:leer entrenos:importar");
    let received: unknown;
    const d = deps({cfg:cfgImport, prepararImportacion:async (_hash,payload)=>{received=payload; return {id:"preview-id"};}});
    const names = async (token:string) => (await rpc(token,"tools/list",{},d)).body.result.tools.map((t:{name:string})=>t.name);
    expect(await names(A.access)).not.toContain("preparar_importacion_entreno");
    expect(await names(B.access)).not.toContain("preparar_importacion_entreno");
    expect(await names(nuevo.access)).toContain("preparar_importacion_entreno");
    const payload={fecha:"2026-03-10",duracion_minutos:41,ejercicios:[{nombre:"Press banca",series:[{repeticiones:8,peso:45},{repeticiones:9}]}]};
    const callInvalid=await call(nuevo.access,"preparar_importacion_entreno",{...payload,user_id:IDS.clientB},d);
    expect(callInvalid.body.error.code).toBe(-32602);
    expect(received).toBeUndefined();
    const res=await call(nuevo.access,"preparar_importacion_entreno",payload,d);
    expect(res.body.result.structuredContent).toMatchObject({estado:"pendiente_de_confirmacion", revisar_en:`${SITE}/oauth/importar?id=preview-id`});
    expect(received).toMatchObject({ejercicios:[{series:[{peso:45},{peso:null}]}]});
    expect((await call(nuevo.access,"confirmar_importacion_entreno",{},d)).body.error.code).toBe(-32602);
  });
});

describe("autenticación en cada petición", () => {
  it("anónimo → 401 con WWW-Authenticate (metadatos del recurso y scope)", async () => {
    const r = await rpc(null, "initialize", { protocolVersion: "2025-06-18" });
    expect(r.status).toBe(401);
    expect(r.www).toContain(`resource_metadata="${SITE}/.well-known/oauth-protected-resource/api/mcp"`);
    expect(r.www).toContain(`scope="entrenos:leer"`);
  });
  it("token inventado, refresh token, sesión normal de la app o JWT → 401 invalid_token", async () => {
    for (const t of ["lmat_inventado", A.refresh, TOKENS.clientA, "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.x", A.access + "x"]) {
      const r = await rpc(t, "tools/list");
      expect(r.status, t.slice(0, 12)).toBe(401);
      expect(r.www).toContain(`error="invalid_token"`);
    }
  });
  it("token válido → funciona; tras desconectarlo el usuario → 401 al momento", async () => {
    expect((await rpc(A.access, "tools/list")).status).toBe(200);
    const [c] = await w.store.conexiones(IDS.clientA);
    await w.store.revocarConexion(IDS.clientA, c.id);
    expect((await rpc(A.access, "tools/list")).status).toBe(401);
    // B no se ve afectado.
    expect((await rpc(B.access, "tools/list")).status).toBe(200);
  });
  it("el entrenador revoca el acceso → 401; acceso caducado → 401", async () => {
    await w.store.revocarAcceso(IDS.clientA);
    expect((await rpc(A.access, "tools/list")).status).toBe(401);
    await w.db.query("update lidomare_mcp.accesos set expira_en = now() - interval '1 minute' where user_id = $1", [IDS.clientB]);
    expect((await rpc(B.access, "tools/list")).status).toBe(401);
  });
  it("fuera del piloto → 403 aunque el token sea válido", async () => {
    const soloB = cfgDe({ MCP_PILOT_USER_IDS: IDS.clientB });
    const r = await rpc(A.access, "tools/list", undefined, deps({ cfg: soloB }));
    expect(r.status).toBe(403);
    expect(r.www).toContain(`error="insufficient_scope"`);
  });
  it("token emitido para otro despliegue (otro recurso) → 401", async () => {
    const otro = cfgDe({ NEXT_PUBLIC_SITE_URL: "https://otra.example.test" });
    expect((await rpc(A.access, "tools/list", undefined, deps({ cfg: otro }))).status).toBe(401);
  });
  it("MCP desactivado → 404; Origin de navegador no permitido → 403; límite → 429", async () => {
    expect((await rpc(A.access, "tools/list", undefined, deps({ cfg: { ...cfg, enabled: false } }))).status).toBe(404);
    expect((await rpc(A.access, "ping", undefined, deps(), { origin: "https://evil.example" })).status).toBe(403);
    expect((await rpc(A.access, "ping", undefined, deps({ rateLimit: () => false }))).status).toBe(429);
  });
  it("base de datos caída → 503 (no 401: el asistente no pide reautorizar)", async () => {
    expect((await rpc(A.access, "ping", undefined, deps({ identify: async () => Promise.reject(new Error("down")) }))).status).toBe(503);
  });
});

describe("protocolo", () => {
  it("initialize, ping, notificaciones (202), GET (405) y método desconocido", async () => {
    const init = await rpc(A.access, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    expect(init.body.result.protocolVersion).toBe("2025-06-18");
    expect(init.body.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(init.body.result.instructions).toMatch(/SOLO LECTURA/);
    expect((await rpc(A.access, "ping")).body.result).toEqual({});
    const h = { "content-type": "application/json", authorization: `Bearer ${A.access}` };
    expect((await handleMcp(new Request(RESOURCE, { method: "POST", headers: h, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }), deps())).status).toBe(202);
    expect((await handleMcp(new Request(RESOURCE, { headers: h }), deps())).status).toBe(405);
    expect((await rpc(A.access, "resources/list")).body.error.code).toBe(-32601);
  });
  it("tools/list: todas de solo lectura, sin parámetros de identidad y additionalProperties=false", async () => {
    const r = await rpc(A.access, "tools/list");
    expect(r.body.result.tools.map((x: { name: string }) => x.name)).toEqual(TOOLS.map((x) => x.name));
    for (const tool of r.body.result.tools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(Object.keys(tool.inputSchema.properties).some((k) => /user|usuario|email|cliente|client/i.test(k))).toBe(false);
    }
  });
});

describe("aislamiento y escritura", () => {
  it("A nunca recibe datos de B, comentarios, notas del entrenador ni salud (todas las herramientas)", async () => {
    const salida: unknown[] = [];
    for (const t of TOOLS) {
      const args = t.name === "progreso_ejercicio" ? { ejercicio: "press" } : {};
      salida.push(await sc(A.access, t.name, args));
    }
    salida.push(await sc(A.access, "detalle_sesion", { sesion_id: F.sesA1 }));
    const todo = JSON.stringify(salida);
    for (const s of [...SECRETOS, IDS.clientB, F.sesB1]) expect(todo).not.toContain(s);
  });
  it("B con su token solo ve lo suyo", async () => {
    const r = await sc(B.access, "records_personales");
    expect(r.records.map((x: { mejor_peso: { peso: number } }) => x.mejor_peso.peso)).toEqual([121.5]);
    const l = await sc(B.access, "listar_sesiones");
    expect(l.sesiones.map((s: { sesion_id: string }) => s.sesion_id)).toEqual([F.sesB1]);
    expect(JSON.stringify(l)).not.toContain("COMENTARIO");
  });
  it("pedir datos ajenos por parámetro → -32602; la sesión de otro por id → no encontrada", async () => {
    for (const extra of [{ user_id: IDS.clientB }, { email: "cliente.b@example.test" }, { sub: IDS.clientB }]) {
      expect((await call(A.access, "listar_sesiones", extra)).body.error.code).toBe(-32602);
    }
    const d = await sc(A.access, "detalle_sesion", { sesion_id: F.sesB1 });
    expect(d.encontrada).toBe(false);
  });
  it("no existe ninguna herramienta de escritura; nada cambia en la app", async () => {
    // (consultar una tabla vacía la crea en el simulador: se comparan las que tienen filas)
    const filas = () => JSON.stringify(Object.entries(w.world.tables).filter(([, v]) => v.length).sort());
    const antes = filas();
    for (const name of ["crear_sesion", "borrar_sesion", "actualizar_serie"]) {
      expect((await call(A.access, name, { fecha: "2026-12-01" })).body.error.code).toBe(-32602);
    }
    for (const t of TOOLS) await call(A.access, t.name, t.name === "progreso_ejercicio" ? { ejercicio: "press" } : {});
    expect(filas()).toBe(antes);
    expect(w.world.calls.filter((c) => /^(insert|update|upsert|delete):/.test(c))).toEqual([]);
    expect(w.world.calls.filter((c) => c.startsWith("from:")).length).toBeGreaterThan(10);
  });
});

describe("preguntas de ejemplo", () => {
  it("¿cuál es mi récord en press banca? (1RM marcado como estimado)", async () => {
    const r = await sc(A.access, "records_personales", { ejercicio: "press banca" });
    expect(r.records).toHaveLength(1);
    expect(r.records[0].mejor_peso).toEqual({ peso: 70, reps: 5, fecha: "2026-12-14" });
    expect(r.records[0].rm_estimado.estimado).toBe(true);
    expect(r.fecha_hoy).toBe(HOY);
  });
  it("¿cuánto he mejorado en press en 3 meses?", async () => {
    const r = await sc(A.access, "progreso_ejercicio", { ejercicio: "banca press", desde: "2026-09-15", hasta: HOY });
    expect(r.encontrado).toBe(true);
    expect(r.mejora).toMatchObject({ desde: { fecha: "2026-11-09", top_peso: 65 }, hasta: { fecha: "2026-12-14", top_peso: 70 }, cambio_top_peso_kg: 5, cambio_top_peso_pct: 7.7 });
    expect(JSON.stringify(r)).not.toContain("sesion_id");
  });
  it("¿qué hice en mi último entrenamiento? (fuerza, cardio y funcional; sin la sesión sin terminar)", async () => {
    const r = await sc(A.access, "detalle_sesion");
    expect(r.encontrada).toBe(true);
    expect(r.sesion).toMatchObject({ id: F.sesA3, fecha: "2026-12-14", nombre: "Torso A", duracion_minutos: 70 });
    expect(r.sesion.fuerza).toEqual([{ ejercicio: "Press banca", grupo_muscular: "Pecho", series: [{ serie: 1, peso: 70, reps: 5, completada: true }, { serie: 2, peso: 70, reps: 4, completada: true }] }]);
    expect(r.sesion.cardio[0]).toMatchObject({ bloque: "Remo ergómetro", maquina: "remo", rondas: [expect.objectContaining({ watts: 210, distancia_metros_real: 500 })] });
    expect(r.sesion.funcional[0]).toMatchObject({ bloque: "Finisher", formato: "AMRAP", registros: [{ ejercicio: "Kettlebell swing", tipo: "reps", kg: 20, reps: 30, calorias: null, metros: null }] });
    expect(r.sesion.secciones_no_disponibles).toEqual([]);
    expect(JSON.stringify(r)).not.toContain("COMENTARIO");
  });
  it("¿cuántas series de pecho he hecho esta semana?", async () => {
    const r = await sc(A.access, "volumen", { desde: "2026-12-14", hasta: HOY });
    expect(r.semana_actual_desde).toBe("2026-12-14");
    expect(r.periodos).toEqual([expect.objectContaining({ periodo: "2026-12-14", series_por_grupo: { Pecho: 2 } })]);
  });
  it("¿qué grupos musculares he entrenado menos? y resumen general", async () => {
    const r = await sc(A.access, "resumen_entrenamiento", { desde: "2026-09-01", hasta: HOY });
    expect(r.sesiones).toBe(3);
    expect(r.ultimo_entrenamiento).toEqual({ sesion_id: F.sesA3, fecha: "2026-12-14", nombre: "Torso A" });
    expect(r.grupos_menos_trabajados.map((g: { grupo: string }) => g.grupo)).toEqual(["Espalda", "Pierna", "Pecho"]);
  });
  it("comparar periodos (últimos N días y rangos explícitos)", async () => {
    const a = await sc(A.access, "comparar_periodos", { dias: 30 });
    expect(a.actual).toMatchObject({ sesiones: 1, series: 2 });
    expect(a.anterior).toMatchObject({ sesiones: 1, series: 2 });
    const b = await sc(A.access, "comparar_periodos", { desde_a: "2026-09-01", hasta_a: "2026-09-30", desde_b: "2026-12-01", hasta_b: "2026-12-31" });
    expect(b.periodo_a.sesiones).toBe(1);
    expect(b.periodo_b.sesiones).toBe(1);
    expect((await call(A.access, "comparar_periodos", { desde_a: "2026-09-01" })).body.error.code).toBe(-32602);
  });
  it("validación de argumentos", async () => {
    expect((await call(A.access, "volumen", { desde: "2026-12-01", hasta: "2026-11-01" })).body.error.code).toBe(-32602);
    expect((await call(A.access, "listar_sesiones", { limite: 1000 })).body.error.code).toBe(-32602);
    expect((await call(A.access, "detalle_sesion", { sesion_id: "1 or 1=1" })).body.error.code).toBe(-32602);
    expect((await call(A.access, "progreso_ejercicio", {})).body.error.code).toBe(-32602);
  });
});
