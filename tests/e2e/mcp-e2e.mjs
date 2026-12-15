// Prueba extremo a extremo del MCP contra `next start` (build de producción)
// + Supabase simulado (GoTrue y PostgREST de tests/e2e/mock-supabase.mjs)
// + estado OAuth en PGlite con la migración REAL.
//
// Incluye un cliente INDEPENDIENTE: el SDK oficial de MCP
// (@modelcontextprotocol/sdk), que hace él mismo el descubrimiento (RFC 9728
// y 8414), el registro dinámico, PKCE, el canje y la renovación.
//
// Uso: npm run build (con NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 y
//      NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy-anon) y luego npm run test:e2e:mcp
// Sin red externa ni datos reales. NO sustituye a la prueba con Claude y
// ChatGPT reales (docs/mcp.md).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { createWorld, startMock, IDS, FIX } from "./mock-supabase.mjs";
import { createMcpDb, pgRpc } from "../helpers/pgMcp.mjs";

const PORT = 3101;
const BASE = `http://localhost:${PORT}`;
const MCP = `${BASE}/api/mcp`;
const CLAUDE_CB = "https://claude.ai/api/mcp/auth_callback";
const CHATGPT_CB = "https://chatgpt.com/connector_platform_oauth_redirect";

// ── Supabase simulado + PGlite ──
// Rol de entrenador = lista de lib/admin.ts (como en smoke.mjs; no se imprime).
const trainerEmail = readFileSync(new URL("../../lib/admin.ts", import.meta.url), "utf8").match(/"([^"]+@[^"]+)"/)[1];
const world = createWorld(trainerEmail);
world.serviceKey = "dummy-service";
world.anonKey = "dummy-anon";
for (const s of world.tables.sesiones) if (s.user_id === IDS.clientA) s.comentario = "COMENTARIO-PRIVADO-A";
for (const s of world.tables.sesiones) if (s.user_id === IDS.clientB) s.comentario = "COMENTARIO-PRIVADO-B";
world.tables.notas_entrenador = [{ id: "n1", cliente_id: IDS.clientA, autor_id: IDS.trainer, texto: "NOTA-PRIVADA-ENTRENADOR" }];
world.tables.wellness_entries = [{ id: "w1", user_id: IDS.clientA, dolor: 7, nota: "DOLOR-PRIVADO" }];
const pg = await createMcpDb([IDS.trainer, IDS.clientA, IDS.clientB, IDS.outsider, IDS.nuevo]);
world.rpc = (fn, args, role) => pgRpc(pg, role)(fn, args);
await pgRpc(pg)("mcp_acceso_habilitar", { p_user_id: IDS.clientA, p_dias: 30 });
await pgRpc(pg)("mcp_acceso_habilitar", { p_user_id: IDS.clientB, p_dias: 30 });
const mock = await startMock(world);

const app = spawn("npx", ["next", "start", "-p", String(PORT)], {
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "dummy-anon",
    SUPABASE_SERVICE_ROLE_KEY: "dummy-service",
    NEXT_PUBLIC_SITE_URL: BASE,
    MCP_ENABLED: "true",
    // Piloto: A y B. El resto (outsider, entrenador) fuera.
    MCP_PILOT_USER_IDS: `${IDS.clientA},${IDS.clientB}`,
    RESEND_API_KEY: "",
    NEXT_TELEMETRY_DISABLED: "1",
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

// ── utilidades ──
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
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} esperado ${JSON.stringify(b)}, obtenido ${JSON.stringify(a)}`);
}
function ok(c, what) {
  if (!c) throw new Error(what);
}
function cookieFor(token) {
  const user = world.users.find((u) => u.id === world.tokens.get(token));
  const s = { access_token: token, refresh_token: `r-${token}`, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user };
  return `sb-127-auth-token=base64-${Buffer.from(JSON.stringify(s)).toString("base64url")}`;
}
const appToken = { a: "tok-a", b: "tok-b", out: "tok-out", trainer: "tok-trainer" };
const b64url = (b) => Buffer.from(b).toString("base64url");
const pkce = () => {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
};
async function mcp(token, method, params, id = 1) {
  const r = await fetch(MCP, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
  });
  const t = await r.text();
  return { status: r.status, www: r.headers.get("www-authenticate"), body: t ? JSON.parse(t) : null };
}
const tool = async (token, name, args = {}) => (await mcp(token, "tools/call", { name, arguments: args })).body;

/** El usuario, en su navegador con la sesión de la app, ve la pantalla y decide. */
async function usuarioDecide(authorizeUrl, appTok, decision = "aprobar") {
  const u = new URL(authorizeUrl);
  if (u.origin + u.pathname !== `${BASE}/oauth/authorize`) throw new Error(`authorization_endpoint inesperado: ${u}`);
  const sinSesion = await fetch(u, { redirect: "manual" });
  eq(sinSesion.status, 307, "sin sesión → login");
  ok((sinSesion.headers.get("location") ?? "").includes("/login?next=%2Foauth%2Fauthorize"), "vuelve a la autorización tras el login");
  const conSesion = await fetch(u, { headers: { cookie: cookieFor(appTok) }, redirect: "manual" });
  eq(conSesion.status, 200, "pantalla con sesión");
  eq(conSesion.headers.get("x-frame-options"), "DENY", "anti-clickjacking");
  const ver = await (await fetch(`${BASE}/api/oauth/solicitud?${u.searchParams}`, { headers: { authorization: `Bearer ${appTok}` } })).json();
  const params = Object.fromEntries(u.searchParams);
  const r = await fetch(`${BASE}/api/oauth/autorizar`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${appTok}` }, body: JSON.stringify({ ...params, decision }) });
  const j = await r.json();
  return { ver, status: r.status, redirect: j.redirect_url ? new URL(j.redirect_url) : null, error: j.error };
}

const SECRETOS = ["COMENTARIO-PRIVADO", "NOTA-PRIVADA", "DOLOR-PRIVADO", "cliente.b@example.test", IDS.clientB, FIX.sesB1];
const snapshot = () => JSON.stringify(Object.entries(world.tables).filter(([, v]) => v.length).sort());
const tablasAntes = snapshot();

let A = null; // tokens de A (cliente tipo Claude, vía SDK)
let A2 = null; // tokens de A (cliente tipo ChatGPT, a mano)

try {
  await check("1. descubrimiento: 401 con WWW-Authenticate → RFC 9728 → RFC 8414", async () => {
    const r = await mcp(null, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "0" } });
    eq(r.status, 401, "anónimo");
    const m = r.www.match(/resource_metadata="([^"]+)"/);
    eq(m?.[1], `${BASE}/.well-known/oauth-protected-resource/api/mcp`, "resource_metadata");
    const prm = await (await fetch(m[1])).json();
    eq(prm.resource, MCP, "resource = URL del MCP exacta");
    eq(prm.authorization_servers, [BASE]);
    eq((await (await fetch(`${BASE}/.well-known/oauth-protected-resource`)).json()).resource, MCP, "PRM en la raíz");
    const as = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
    eq(as.issuer, BASE);
    eq(as.code_challenge_methods_supported, ["S256"]);
    eq(as.token_endpoint_auth_methods_supported, ["none"]);
    ok(as.registration_endpoint && as.client_id_metadata_document_supported === true, "DCR y CIMD anunciados");
    const pre = await fetch(`${BASE}/api/oauth/token`, { method: "OPTIONS" });
    eq(pre.status, 204, "CORS preflight del token");
  });

  await check("2. SDK oficial de MCP (como Claude): DCR + PKCE + consentimiento + canje + herramientas", async () => {
    let codeVerifier = "";
    let tokens;
    let info;
    let authUrl = null;
    const provider = {
      get redirectUrl() {
        return CLAUDE_CB;
      },
      get clientMetadata() {
        return { client_name: "SDK de prueba", redirect_uris: [CLAUDE_CB], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
      },
      state: () => "estado-sdk",
      clientInformation: () => info,
      saveClientInformation: (i) => (info = i),
      tokens: () => tokens,
      saveTokens: (t) => (tokens = t),
      redirectToAuthorization: (u) => (authUrl = u),
      saveCodeVerifier: (v) => (codeVerifier = v),
      codeVerifier: () => codeVerifier,
    };
    const t1 = new StreamableHTTPClientTransport(new URL(MCP), { authProvider: provider });
    let unauthorized = false;
    try {
      await new Client({ name: "sdk-e2e", version: "1.0.0" }).connect(t1);
    } catch (e) {
      unauthorized = e instanceof UnauthorizedError;
      if (!unauthorized) throw e;
    }
    ok(unauthorized && authUrl, "el SDK pide autorización");
    ok(info?.client_id?.startsWith("lmcl_"), "registrado por DCR");
    eq(authUrl.searchParams.get("resource"), MCP, "el SDK envía resource");
    eq(authUrl.searchParams.get("code_challenge_method"), "S256");
    const d = await usuarioDecide(authUrl, appToken.a);
    eq(d.ver.estado, "pedir");
    eq(d.ver.asistente, "Claude");
    eq(d.redirect.origin + d.redirect.pathname, CLAUDE_CB);
    eq(d.redirect.searchParams.get("state"), "estado-sdk");
    eq(d.redirect.searchParams.get("iss"), BASE, "RFC 9207");
    await t1.finishAuth(d.redirect.searchParams.get("code"));
    ok(tokens?.access_token?.startsWith("lmat_") && tokens.refresh_token?.startsWith("lmrt_"), "tokens opacos");
    const client = new Client({ name: "sdk-e2e", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(MCP), { authProvider: provider }));
    const { tools } = await client.listTools();
    ok(tools.length === 8 && tools.every((t) => t.annotations?.readOnlyHint === true), "8 herramientas, todas de solo lectura");
    const rec = await client.callTool({ name: "records_personales", arguments: { ejercicio: "press banca" } });
    eq(rec.structuredContent.records[0].mejor_peso, { peso: 65, reps: 6, fecha: "2026-11-09" }, "récord de A");
    await client.close();
    A = { ...tokens, clientId: info.client_id };
  });

  await check("3. recorrido manual como ChatGPT (retorno de ChatGPT, resource, form-urlencoded)", async () => {
    const reg = await fetch(`${BASE}/api/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [CHATGPT_CB] }) });
    eq(reg.status, 201);
    const { client_id } = await reg.json();
    const { verifier, challenge } = pkce();
    const q = new URLSearchParams({ response_type: "code", client_id, redirect_uri: CHATGPT_CB, code_challenge: challenge, code_challenge_method: "S256", state: "st-gpt", scope: "entrenos:leer offline_access", resource: MCP });
    const d = await usuarioDecide(`${BASE}/oauth/authorize?${q}`, appToken.a);
    eq(d.ver.asistente, "ChatGPT");
    const code = d.redirect.searchParams.get("code");
    const tok = await fetch(`${BASE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CHATGPT_CB, code_verifier: verifier, client_id, resource: MCP }) });
    eq(tok.status, 200);
    A2 = { ...(await tok.json()), clientId: client_id };
    eq((await mcp(A2.access_token, "tools/list")).status, 200);
    // El mismo código otra vez → invalid_grant y la conexión queda revocada.
    const again = await fetch(`${BASE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CHATGPT_CB, code_verifier: verifier, client_id }) });
    eq((await again.json()).error, "invalid_grant");
    eq((await mcp(A2.access_token, "tools/list")).status, 401, "código reutilizado → conexión revocada");
  });

  await check("4. aislamiento: A solo ve lo suyo con todas las herramientas; B solo lo suyo", async () => {
    const salida = [];
    for (const [name, args] of [["resumen_entrenamiento", { desde: "2026-01-01" }], ["listar_sesiones", {}], ["detalle_sesion", { sesion_id: FIX.sesA1 }], ["records_personales", {}], ["progreso_ejercicio", { ejercicio: "press" }], ["volumen", {}], ["comparar_periodos", {}], ["buscar_ejercicios", {}]]) {
      const r = await tool(A.access_token, name, args);
      ok(r.result && !r.result.isError, `${name}: ${JSON.stringify(r.error ?? r.result)}`);
      salida.push(r.result.structuredContent);
    }
    const txt = JSON.stringify(salida);
    for (const s of SECRETOS) ok(!txt.includes(s), `A ha recibido ${s}`);
    eq((await tool(A.access_token, "detalle_sesion", { sesion_id: FIX.sesB1 })).result.structuredContent.encontrada, false, "sesión de B por id");
    eq((await tool(A.access_token, "listar_sesiones", { user_id: IDS.clientB })).error.code, -32602, "parámetro user_id");
    // B se conecta con su propia cuenta.
    const { verifier, challenge } = pkce();
    const q = new URLSearchParams({ response_type: "code", client_id: A.clientId, redirect_uri: CLAUDE_CB, code_challenge: challenge, code_challenge_method: "S256", resource: MCP });
    const d = await usuarioDecide(`${BASE}/oauth/authorize?${q}`, appToken.b);
    const tb = await (await fetch(`${BASE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: d.redirect.searchParams.get("code"), redirect_uri: CLAUDE_CB, code_verifier: verifier, client_id: A.clientId }) })).json();
    const rb = (await tool(tb.access_token, "records_personales")).result.structuredContent;
    eq(rb.records.map((r) => r.mejor_peso.peso), [120], "B ve solo su récord");
    ok(!JSON.stringify(rb).includes("COMENTARIO"), "sin comentarios");
  });

  await check("5. escritura imposible: no hay herramientas de escritura y nada cambia", async () => {
    for (const name of ["crear_sesion", "borrar_sesion", "actualizar_serie"]) eq((await tool(A.access_token, name, { fecha: "2026-12-01" })).error.code, -32602, name);
    eq(snapshot(), tablasAntes, "tablas de la app intactas");
  });

  await check("6. la credencial del MCP no sirve en la app ni en Supabase", async () => {
    for (const path of ["/api/me/estadisticas", "/api/oauth/conexiones", `/api/admin/antifragil/${IDS.clientA}`]) {
      eq((await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${A.access_token}` } })).status, 401, path);
    }
    const supa = await fetch("http://127.0.0.1:54321/rest/v1/rpc/mcp_conexiones_listar", { method: "POST", headers: { apikey: "dummy-anon", authorization: `Bearer ${A.access_token}`, "content-type": "application/json" }, body: JSON.stringify({ p_user_id: IDS.clientA }) });
    eq(supa.status, 401, "PostgREST (simulado) rechaza la credencial");
    const anon = await fetch("http://127.0.0.1:54321/rest/v1/rpc/mcp_conexiones_listar", { method: "POST", headers: { apikey: "dummy-anon", "content-type": "application/json" }, body: JSON.stringify({ p_user_id: IDS.clientA }) });
    eq(anon.status, 401, "anon no puede ejecutar mcp_* (permiso en Postgres)");
    const deUsuario = await fetch("http://127.0.0.1:54321/rest/v1/rpc/mcp_conexiones_listar", { method: "POST", headers: { apikey: "dummy-anon", authorization: "Bearer tok-a", "content-type": "application/json" }, body: JSON.stringify({ p_user_id: IDS.clientB }) });
    eq(deUsuario.status, 401, "un usuario con sesión tampoco");
  });

  await check("7. renovación con rotación (refresh)", async () => {
    const r = await fetch(`${BASE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: A.refresh_token, client_id: A.clientId }) });
    eq(r.status, 200);
    const n = await r.json();
    ok(n.refresh_token !== A.refresh_token, "refresh rotado");
    eq((await mcp(n.access_token, "tools/list")).status, 200);
    const viejo = await fetch(`${BASE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: A.refresh_token, client_id: A.clientId }) });
    eq([viejo.status, (await viejo.json()).error], [400, "invalid_grant"], "refresh viejo");
    A = { ...A, ...n };
  });

  await check("8. Perfil → Conectar con IA: solo el piloto lo ve; desconectar revoca al momento", async () => {
    for (const t of [appToken.out, appToken.trainer]) eq((await fetch(`${BASE}/api/oauth/conexiones`, { headers: { authorization: `Bearer ${t}` } })).status, 404, `fuera del piloto (${t})`);
    const r = await (await fetch(`${BASE}/api/oauth/conexiones`, { headers: { authorization: `Bearer ${appToken.a}` } })).json();
    eq(r.url_mcp, MCP);
    eq(r.conexiones.length, 1, "una conexión activa (la de ChatGPT se revocó en el paso 3)");
    eq((await fetch(`${BASE}/perfil`, { headers: { cookie: cookieFor(appToken.a) }, redirect: "manual" })).status, 200, "perfil carga");
    const del = await fetch(`${BASE}/api/oauth/conexiones?id=${r.conexiones[0].id}`, { method: "DELETE", headers: { authorization: `Bearer ${appToken.a}` } });
    eq(await del.json(), { revocadas: 1 });
    eq((await mcp(A.access_token, "tools/list")).status, 401, "access revocado");
    const rf = await fetch(`${BASE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: A.refresh_token, client_id: A.clientId }) });
    eq((await rf.json()).error, "invalid_grant", "refresh revocado");
  });

  await check("9. fuera del piloto no se puede autorizar; retorno ajeno no redirige", async () => {
    const { challenge } = pkce();
    const q = new URLSearchParams({ response_type: "code", client_id: A.clientId, redirect_uri: CLAUDE_CB, code_challenge: challenge, code_challenge_method: "S256" });
    const d = await usuarioDecide(`${BASE}/oauth/authorize?${q}`, appToken.out);
    eq(d.ver.estado, "no-permitido");
    eq(d.status, 403, "aprobar fuera del piloto");
    const malo = new URLSearchParams({ ...Object.fromEntries(q), redirect_uri: "https://evil.example/cb" });
    const r = await fetch(`${BASE}/api/oauth/solicitud?${malo}`, { headers: { authorization: `Bearer ${appToken.a}` } });
    eq(r.status, 400);
    ok(!(await r.text()).includes("evil.example"), "no redirige al dominio ajeno");
    const reg = await fetch(`${BASE}/api/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }) });
    eq(reg.status, 400, "DCR con retorno ajeno");
  });

  await check("10. el entrenador revoca el acceso: corta todo", async () => {
    // B tiene una conexión (paso 4)
    const r = await fetch(`${BASE}/api/admin/antifragil/${IDS.clientB}/mcp-acceso`, { method: "DELETE", headers: { authorization: `Bearer ${appToken.trainer}` } });
    eq(r.status, 200);
    eq((await r.json()).acceso.conexiones_activas, 0);
    const g = await fetch(`${BASE}/api/admin/antifragil/${IDS.outsider}/mcp-acceso`, { method: "POST", headers: { authorization: `Bearer ${appToken.trainer}`, "content-type": "application/json" }, body: JSON.stringify({ dias: 30 }) });
    ok(g.status === 404 || g.status === 409, `no se habilita fuera del piloto (${g.status})`);
  });
} finally {
  app.kill("SIGTERM");
  await mock.close?.();
  for (const [s, n] of results) console.log(`${s.padEnd(5)} ${n}`);
  const fallos = results.filter(([s]) => s !== "OK").length;
  console.log(`\n${results.length - fallos}/${results.length} OK`);
  if (fallos) {
    console.log("\n--- log de la app (final) ---\n" + appLog.slice(-3000));
    process.exitCode = 1;
  }
}
