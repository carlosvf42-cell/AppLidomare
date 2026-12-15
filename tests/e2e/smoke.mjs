// Smoke test de recorridos reales contra `next start` + Supabase simulado.
// Uso: npm run build (con NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321)
//      node tests/e2e/smoke.mjs
// No usa red externa ni credenciales reales. RESEND_API_KEY se deja vacía:
// el envío de correo falla en local a propósito (nunca se manda nada).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createWorld, startMock, IDS, FIX } from "./mock-supabase.mjs";

const PORT = 3100;
const BASE = `http://localhost:${PORT}`;
const trainerEmail = readFileSync(new URL("../../lib/admin.ts", import.meta.url), "utf8").match(/"([^"]+@[^"]+)"/)[1];

const world = createWorld(trainerEmail);
world.log = [];
const mock = await startMock(world);

const app = spawn("npx", ["next", "start", "-p", String(PORT)], {
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "dummy-anon",
    SUPABASE_SERVICE_ROLE_KEY: "dummy-service",
    NEXT_PUBLIC_SITE_URL: BASE,
    RESEND_API_KEY: "",
    NEXT_TELEMETRY_DISABLED: "1",
    MCP_ENABLED: process.env.MCP_ENABLED ?? "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let appLog = "";
app.stdout.on("data", (d) => (appLog += d));
app.stderr.on("data", (d) => (appLog += d));

for (let i = 0; i < 60; i++) {
  try {
    await fetch(`${BASE}/login`);
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 500));
  }
}

function cookieFor(token) {
  const userId = world.tokens.get(token);
  const user = world.users.find((u) => u.id === userId);
  const s = { access_token: token, refresh_token: `r-${token}`, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user };
  return `sb-127-auth-token=base64-${Buffer.from(JSON.stringify(s)).toString("base64url")}`;
}

async function get(path, { token, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookieFor(cookie);
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`${BASE}${path}`, { headers, redirect: "manual" });
}
async function post(path, body, token) {
  return fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    redirect: "manual",
  });
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(["OK", name]);
  } catch (e) {
    results.push(["FALLO", `${name}: ${e.message}`]);
  }
}
function eq(a, b, what = "") {
  if (a !== b) throw new Error(`${what} esperado ${JSON.stringify(b)}, obtenido ${JSON.stringify(a)}`);
}
const loc = (r) => (r.headers.get("location") ?? "").replace(BASE, "");

try {
  // ── Acceso y redirecciones ──
  await check("anónimo en / → /login", async () => {
    const r = await get("/");
    eq(r.status, 307, "status");
    eq(loc(r), "/login");
  });
  await check("anónimo en ruta interna → /login?next=", async () => {
    eq(loc(await get("/progreso")), "/login?next=%2Fprogreso");
  });
  await check("anónimo puede abrir /auth/confirm (enlace de invitación)", async () => {
    eq((await get("/auth/confirm?token_hash=hash_x1234567&type=invite")).status, 200);
  });
  await check("con otra sesión abierta, /auth/confirm NO redirige (antes se perdía la invitación)", async () => {
    eq((await get("/auth/confirm?token_hash=hash_x1234567&type=invite", { cookie: "tok-trainer" })).status, 200);
  });
  await check("/auth/callback sin parámetros → /auth/confirm (conserva #access_token)", async () => {
    eq(loc(await get("/auth/callback?type=invite")), "/auth/confirm?type=invite");
  });
  await check("logueado en /login con next interno → destino; con next externo → /", async () => {
    eq(loc(await get("/login?next=%2Fprogreso", { cookie: "tok-a" })), "/progreso");
    eq(loc(await get("/login?next=%2F%2Fevil.test", { cookie: "tok-a" })), "/");
  });

  // ── Aterrizaje por rol (servidor) ──
  await check("entrenador en / → /admin/antifragil (Entrenos)", async () => {
    eq(loc(await get("/", { cookie: "tok-trainer" })), "/admin/antifragil");
  });
  await check("entrenador ve Entrenos y Clientes", async () => {
    eq((await get("/admin/antifragil", { cookie: "tok-trainer" })).status, 200);
    eq((await get("/admin", { cookie: "tok-trainer" })).status, 200);
    eq((await get("/admin/ajustes", { cookie: "tok-trainer" })).status, 200);
  });
  await check("cliente NO entra en /admin/* (redirige en servidor a /)", async () => {
    for (const p of ["/admin", "/admin/antifragil", `/admin/antifragil/${IDS.clientB}`, "/admin/ajustes"]) {
      eq(loc(await get(p, { cookie: "tok-a" })), "/", p);
    }
  });
  await check("cliente: Inicio, Entrenamientos y Progreso cargan", async () => {
    eq((await get("/", { cookie: "tok-a" })).status, 200, "/");
    eq((await get("/rutinas", { cookie: "tok-a" })).status, 200, "/rutinas");
    eq((await get("/progreso", { cookie: "tok-a" })).status, 200, "/progreso");
  });
  await check("cliente con perfil incompleto (recién invitado) → /onboarding", async () => {
    eq(loc(await get("/", { cookie: "tok-nuevo" })), "/onboarding");
  });
  await check("alertas IA retiradas → /admin/antifragil", async () => {
    eq(loc(await get("/admin/alertas", { cookie: "tok-trainer" })), "/admin/antifragil");
  });
  await check("contenidos y citas siguen accesibles por URL (no se bloquea a nadie)", async () => {
    eq((await get("/citas/asesoramiento")).status, 200, "asesoramiento público");
  });

  // ── APIs ──
  await check("API clientes: 401 anónimo, 403 cliente, 200 entrenador solo Antifrágil", async () => {
    eq((await get("/api/admin/antifragil/clientes")).status, 401);
    eq((await get("/api/admin/antifragil/clientes", { token: "tok-a" })).status, 403);
    const r = await get("/api/admin/antifragil/clientes", { token: "tok-trainer" });
    eq(r.status, 200);
    const ids = (await r.json()).clientes.map((c) => c.id).sort().join(",");
    eq(ids, [IDS.clientA, IDS.clientB].sort().join(","), "clientes");
  });
  await check("detalle de usuario no Antifrágil → 404", async () => {
    eq((await get(`/api/admin/antifragil/${IDS.outsider}`, { token: "tok-trainer" })).status, 404);
  });
  await check("invitación nueva: alta provisionada aunque el correo no salga (502 en local)", async () => {
    const r = await post("/api/invite", { email: "alta.nueva@example.test", id: IDS.outsider }, "tok-trainer");
    const j = await r.json();
    eq(r.status, 502, "status (sin RESEND en local)");
    const u = world.users.find((x) => x.email === "alta.nueva@example.test");
    eq(j.id, u.id, "id devuelto = id de Auth");
    eq(world.tables.user_profiles.find((p) => p.user_id === u.id)?.is_antifragil, true, "perfil Antifrágil");
    eq(world.tables.user_profiles.find((p) => p.user_id === IDS.outsider)?.is_antifragil, false, "id del cuerpo ignorado");
    const link = world.links.at(-1);
    eq(link.redirect_to, `${BASE}/auth/confirm`, "redirect_to");
  });
  await check("invitación a usuario existente → 200 existing, sin enlace", async () => {
    const before = world.links.length;
    const r = await post("/api/invite", { email: "otro@example.test" }, "tok-trainer");
    eq(r.status, 200);
    eq((await r.json()).status, "existing");
    eq(world.links.length, before, "no genera enlace");
  });
  await check("recuperación: respuesta genérica para existente y desconocido", async () => {
    const a = await post("/api/auth/recover", { email: "cliente.a@example.test" });
    const b = await post("/api/auth/recover", { email: "nadie@example.test" });
    eq(a.status, 200);
    eq(b.status, 200);
    eq((await a.json()).message, (await b.json()).message, "mismo mensaje");
  });
  await check("estadísticas: entrenador ve solo al cliente pedido; series no completadas fuera", async () => {
    const r = await get(`/api/admin/antifragil/${IDS.clientA}/estadisticas?ejercicio=${FIX.catPress}`, { token: "tok-trainer" });
    eq(r.status, 200);
    const j = await r.json();
    eq(JSON.stringify(j.totales), JSON.stringify({ sesiones: 2, series: 2, volumen: 870 }));
    eq(j.prs[0].mejor_peso.peso, 65, "PR");
    eq(j.prs[0].rm_estimado.estimado, true, "1RM marcado como estimación");
    eq(j.evolucion.length, 2, "evolución");
  });
  await check("estadísticas: anónimo 401; cliente en ruta de entrenador 403; /api/me ignora user_id ajeno", async () => {
    eq((await get("/api/me/estadisticas")).status, 401);
    eq((await get(`/api/admin/antifragil/${IDS.clientB}/estadisticas`, { token: "tok-a" })).status, 403);
    const me = await (await get(`/api/me/estadisticas?user_id=${IDS.clientB}`, { token: "tok-a" })).json();
    eq(me.totales.sesiones, 2, "solo las de A");
    eq(me.prs[0].mejor_peso.peso, 65, "nunca los 120 de B");
  });
  await check("sesión en vivo: última sesión real y PR histórico por ejercicio", async () => {
    const r = await get(`/api/admin/antifragil/${IDS.clientA}/historial-ejercicios?ids=${FIX.catPress}`, { token: "tok-trainer" });
    eq(r.status, 200);
    const h = (await r.json()).historial[FIX.catPress];
    eq(h.ultima.fecha, "2026-11-09");
    eq(JSON.stringify(h.ultima.series), JSON.stringify([{ serie: 1, peso: 65, reps: 6 }]));
    eq(JSON.stringify(h.record), JSON.stringify({ peso: 65, reps: 6, fecha: "2026-11-09" }));
  });
  await check("duplicar sesión anterior: entreno nuevo sin series copiadas + precarga", async () => {
    const before = world.tables.series_realizadas.length;
    const r = await post(`/api/admin/antifragil/${IDS.clientA}/sesiones/${FIX.sesA2}/repetir`, {}, "tok-trainer");
    eq(r.status, 200);
    const j = await r.json();
    eq(j.prefill_sesion_id, FIX.sesA2);
    eq(world.tables.series_realizadas.length, before, "no se duplican series");
    eq(world.tables.ejercicios_fuerza.filter((e) => e.ejercicio_id === FIX.catPress).length, 2, "estructura copiada");
    const pre = await (await get(`/api/admin/antifragil/${IDS.clientA}/sesiones/${FIX.sesA2}`, { token: "tok-trainer" })).json();
    eq(JSON.stringify(pre.porEjercicio[FIX.catPress]), JSON.stringify([{ numero_serie: 1, peso: 65, repeticiones: 6 }]));
    eq((await post(`/api/admin/antifragil/${IDS.clientB}/sesiones/${FIX.sesA2}/repetir`, {}, "tok-trainer")).status, 404, "sesión de otro cliente");
    eq((await get(`/admin/antifragil/${IDS.clientA}/entreno/${j.entreno_id}/live?prefill=${FIX.sesA2}`, { cookie: "tok-trainer" })).status, 200, "página en vivo");
  });
  await check("ficha del cliente carga; sesión abierta informada", async () => {
    eq((await get(`/admin/antifragil/${IDS.clientA}`, { cookie: "tok-trainer" })).status, 200);
    const d = await (await get(`/api/admin/antifragil/${IDS.clientA}`, { token: "tok-trainer" })).json();
    eq(d.sesion_activa?.sesion_id, "51515151-5151-4515-8515-515151515151");
    const b = await (await get(`/api/admin/antifragil/${IDS.clientB}`, { token: "tok-trainer" })).json();
    eq(b.sesion_activa, null, "huérfana antigua de B");
    const lista = await (await get(`/api/admin/antifragil/clientes`, { token: "tok-trainer" })).json();
    eq(lista.clientes.find((c) => c.id === IDS.clientB)?.sesion_activa, null, "panel: B en «Entrenar»");
  });
  await check("«Entrenar» directo y «Descartar»: sin sesión nueva y sin tocar lo guardado", async () => {
    const guardadas = world.tables.sesiones.filter((s) => s.completada).length;
    const seriesAntes = world.tables.series_realizadas.length;
    const e = await post(`/api/admin/antifragil/${IDS.clientB}/entrenos`, { nombre: null, estado: "programado", bloques: [] }, "tok-trainer");
    eq(e.status, 200, "crear entreno vacío");
    const entrenoId = (await e.json()).id;
    eq((await get(`/admin/antifragil/${IDS.clientB}/entreno/${entrenoId}/live?directo=1`, { cookie: "tok-trainer" })).status, 200, "página en vivo directa");
    const s = await post(`/api/admin/antifragil/${IDS.clientB}/sesiones`, { entreno_id: entrenoId, wellness_entry_id: null }, "tok-trainer");
    eq(s.status, 200, "sesión iniciada");
    const sesionId = (await s.json()).id;
    const activa = await (await get(`/api/admin/antifragil/${IDS.clientB}`, { token: "tok-trainer" })).json();
    eq(activa.sesion_activa?.sesion_id, sesionId, "B con entreno sin terminar");
    const del = (id, token = "tok-trainer") => fetch(`${BASE}/api/admin/antifragil/${IDS.clientB}/sesiones/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
    eq((await del(sesionId, "tok-b")).status, 403, "el cliente no puede descartar");
    const r = await del(sesionId);
    eq(r.status, 200, "descartar");
    eq((await r.json()).entreno_eliminado, true, "entreno vacío retirado");
    const despues = await (await get(`/api/admin/antifragil/${IDS.clientB}`, { token: "tok-trainer" })).json();
    eq(despues.sesion_activa, null, "vuelve a «Entrenar»");
    eq(world.tables.sesiones.some((x) => x.id === sesionId), false, "sesión pendiente eliminada");
    eq(world.tables.sesiones.filter((x) => x.completada).length, guardadas, "sesiones guardadas intactas");
    eq(world.tables.series_realizadas.length, seriesAntes, "series guardadas intactas");
    eq((await del(FIX.sesA2)).status, 404, "sesión de otro cliente");
    const aDone = await fetch(`${BASE}/api/admin/antifragil/${IDS.clientA}/sesiones/${FIX.sesA2}`, { method: "DELETE", headers: { Authorization: "Bearer tok-trainer" } });
    eq(aDone.status, 409, "una sesión guardada no se descarta");
  });
  await check("notas privadas: entrenador crea/lee; cliente no accede", async () => {
    const r = await post(`/api/admin/antifragil/${IDS.clientA}/notas`, { texto: "Nota ficticia de prueba" }, "tok-trainer");
    eq(r.status, 200);
    const list = await (await get(`/api/admin/antifragil/${IDS.clientA}/notas`, { token: "tok-trainer" })).json();
    eq(list.notas.length, 1);
    eq((await get(`/api/admin/antifragil/${IDS.clientA}/notas`, { token: "tok-a" })).status, 403);
    const otro = await (await get(`/api/admin/antifragil/${IDS.clientB}/notas`, { token: "tok-trainer" })).json();
    eq(otro.notas.length, 0, "las notas de A no aparecen en B");
  });
  await check("MCP desactivado por defecto: /api/mcp, metadatos y OAuth → 404", async () => {
    const r = await fetch(`${BASE}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer lmat_x" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    eq(r.status, 404, "/api/mcp");
    for (const p of ["/.well-known/oauth-protected-resource/api/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"]) eq((await get(p)).status, 404, p);
    for (const p of ["/api/oauth/register", "/api/oauth/token", "/api/oauth/revoke"]) eq((await post(p, {})).status, 404, p);
  });
  await check("Conectar con IA: oculto con el MCP apagado; la autorización exige sesión", async () => {
    eq((await get("/api/oauth/conexiones", { token: "tok-a" })).status, 404, "conexiones");
    eq(loc(await get("/oauth/authorize?client_id=abc")), "/login?next=%2Foauth%2Fauthorize%3Fclient_id%3Dabc");
    eq((await get("/api/oauth/solicitud?client_id=abc", { token: "tok-a" })).status, 404, "MCP apagado");
    eq((await post("/api/oauth/autorizar", { client_id: "abc", decision: "aprobar" }, "tok-a")).status, 404, "aprobar con MCP apagado");
    eq((await get("/api/oauth/solicitud?client_id=abc")).status, 401, "anónimo");
  });
  await check("no se invoca ninguna función de IA", async () => {
    eq(world.functionCalls ?? 0, 0);
  });
} finally {
  app.kill("SIGTERM");
  mock.close();
}

const failed = results.filter((r) => r[0] !== "OK");
for (const [s, n] of results) console.log(`${s.padEnd(5)} ${n}`);
console.log(`\n${results.length - failed.length}/${results.length} comprobaciones OK`);
if (failed.length) {
  console.log("\n--- log app (cola) ---\n" + appLog.slice(-3000));
  process.exit(1);
}
