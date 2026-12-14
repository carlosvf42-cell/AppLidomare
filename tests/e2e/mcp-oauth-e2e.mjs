// Prueba de conformidad OAuth 2.1 + MCP de extremo a extremo, haciendo lo
// mismo que ChatGPT / Claude: 401 → metadatos del recurso → metadatos del
// servidor de autorización → registro dinámico → PKCE → consentimiento →
// token → MCP. Además comprueba aislamiento, acceso directo a la API,
// revocación y tokens inválidos. Solo cuentas ficticias.
//
// LOCAL (por defecto): Supabase simulado + `next start`.
//   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 NEXT_PUBLIC_SUPABASE_ANON_KEY=mock-anon-key npm run build
//   node tests/e2e/mcp-oauth-e2e.mjs
//   (Next incrusta NEXT_PUBLIC_* al compilar: con otra clave el mock responde
//   «Invalid API key» y el MCP falla en initialize. El smoke acepta esta.)
//
// STAGING (nunca producción): define todas estas variables.
//   E2E_APP_URL          https://staging.example        (app con MCP activo)
//   E2E_SUPABASE_URL     https://<ref-staging>.supabase.co
//   E2E_ANON_KEY         clave pública (anon/publishable) de staging
//   E2E_A_EMAIL / E2E_A_PASSWORD   cuenta ficticia CON acceso habilitado
//   E2E_B_EMAIL / E2E_B_PASSWORD   cuenta ficticia SIN acceso
//   E2E_REDIRECT_URI     p. ej. https://claude.ai/api/mcp/auth_callback
//                        (debe estar en MCP_ALLOWED_REDIRECT_HOSTS; el
//                        navegador nunca llega a abrirla: se lee el código
//                        de la cabecera Location)
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

const STAGING = !!process.env.E2E_APP_URL;
const PORT = 3101;
let APP = process.env.E2E_APP_URL?.replace(/\/+$/, "") ?? `http://localhost:${PORT}`;
let SUPA = process.env.E2E_SUPABASE_URL?.replace(/\/+$/, "");
let ANON = process.env.E2E_ANON_KEY;
let A = { email: process.env.E2E_A_EMAIL, password: process.env.E2E_A_PASSWORD };
let B = { email: process.env.E2E_B_EMAIL, password: process.env.E2E_B_PASSWORD };
const REDIRECT = process.env.E2E_REDIRECT_URI ?? "https://claude.example.test/api/mcp/auth_callback";

if (STAGING && /vaebfxmshydwxrtmzoei/.test(SUPA ?? "")) {
  console.error("Este script no se ejecuta contra el proyecto de producción.");
  process.exit(2);
}

let mock = null;
let app = null;
let appLog = "";
if (!STAGING) {
  const m = await import("./mock-supabase-oauth.mjs");
  SUPA = m.MOCK_URL;
  ANON = m.ANON_KEY;
  A = m.USERS.a;
  B = m.USERS.b;
  mock = await m.startOAuthMock({ siteUrl: APP, habilitados: [m.USERS.a.id] });
  app = spawn("npx", ["next", "start", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: m.MOCK_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: m.ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: m.SERVICE_KEY,
      NEXT_PUBLIC_SITE_URL: APP,
      RESEND_API_KEY: "",
      NEXT_TELEMETRY_DISABLED: "1",
      MCP_ENABLED: "true",
      MCP_ALLOWED_CLIENT_IDS: "",
      MCP_ALLOWED_REDIRECT_HOSTS: "claude.example.test,chatgpt.example.test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.on("data", (d) => (appLog += d));
  app.stderr.on("data", (d) => (appLog += d));
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(`${APP}/login`);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

// ---------- utilidades ----------
let fallos = 0;
const resultados = [];
async function paso(nombre, fn) {
  try {
    await fn();
    resultados.push(`  ok    ${nombre}`);
  } catch (e) {
    fallos++;
    resultados.push(`  FALLO ${nombre}\n        ${e?.message ?? e}`);
  }
}
function assert(c, msg) {
  if (!c) throw new Error(msg);
}
const b64url = (b) => Buffer.from(b).toString("base64url");
const claims = (jwt) => JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8"));

async function login(u) {
  const r = await fetch(`${SUPA}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: u.email, password: u.password }) });
  const j = await r.json();
  assert(r.ok && j.access_token, `login ${u.email}: ${r.status}`);
  return j.access_token;
}
let rpcId = 0;
async function mcp(token, method, params, extra = {}) {
  const r = await fetch(`${APP}/api/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25", ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, ...(params ? { params } : {}) }),
  });
  const text = await r.text();
  return { status: r.status, www: r.headers.get("www-authenticate"), body: text ? JSON.parse(text) : null };
}
const rest = (token, path, init = {}) =>
  fetch(`${SUPA}/rest/v1${path}`, { ...init, headers: { apikey: ANON, authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) } });

// Flujo de autorización completo (lo que hace el asistente + la pantalla de consentimiento).
async function autorizar(as, client, userToken, { decision = "aprobar" } = {}) {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(12));
  const u = new URL(as.authorization_endpoint);
  Object.entries({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state, scope: "email", resource: `${APP}/api/mcp` }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r1 = await fetch(u, { redirect: "manual" });
  assert(r1.status >= 300 && r1.status < 400, `authorize debería redirigir a la pantalla de consentimiento (${r1.status})`);
  const consent = new URL(r1.headers.get("location"), APP);
  assert(consent.pathname === "/oauth/consent", `consentimiento en ${consent.pathname}`);
  const authorizationId = consent.searchParams.get("authorization_id");
  const info = await fetch(`${APP}/api/oauth/acceso?authorization_id=${authorizationId}`, { headers: { authorization: `Bearer ${userToken}` } });
  const infoJ = await info.json();
  const dec = await fetch(`${APP}/api/oauth/autorizar`, { method: "POST", headers: { authorization: `Bearer ${userToken}`, "content-type": "application/json" }, body: JSON.stringify({ authorization_id: authorizationId, decision }) });
  const decJ = await dec.json();
  return { verifier, state, info: { status: info.status, ...infoJ }, decision: { status: dec.status, ...decJ } };
}
async function canjear(as, client, code, verifier, extra = {}) {
  const r = await fetch(as.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier, resource: `${APP}/api/mcp`, ...extra }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

// ---------- recorrido ----------
let prm, as, client, tokenA, tokenB, oauthA, refreshA;

await paso("sin token: 401 con WWW-Authenticate → metadatos del recurso (RFC 9728)", async () => {
  const r = await mcp(null, "initialize");
  assert(r.status === 401, `status ${r.status}`);
  const m = (r.www ?? "").match(/resource_metadata="([^"]+)"/);
  assert(m, `WWW-Authenticate: ${r.www}`);
  const pr = await fetch(m[1]);
  prm = await pr.json();
  assert(pr.ok && prm.resource === `${APP}/api/mcp`, `resource ${prm.resource}`);
  assert(Array.isArray(prm.authorization_servers) && prm.authorization_servers[0] === `${SUPA}/auth/v1`, `authorization_servers ${prm.authorization_servers}`);
});

await paso("metadatos del servidor de autorización (RFC 8414 con inserción de ruta, y OIDC): emisor exacto, S256, DCR", async () => {
  const iss = new URL(prm.authorization_servers[0]);
  const candidatos = [`${iss.origin}/.well-known/oauth-authorization-server${iss.pathname}`, `${iss.origin}/.well-known/openid-configuration${iss.pathname}`, `${prm.authorization_servers[0]}/.well-known/openid-configuration`];
  const vistos = [];
  for (const c of candidatos) {
    const r = await fetch(c);
    vistos.push(`${r.status} ${c}`);
    if (r.ok && !as) as = await r.json();
  }
  assert(as, `ningún documento de metadatos: ${vistos.join(" | ")}`);
  assert(as.issuer === prm.authorization_servers[0], `issuer ${as.issuer} ≠ ${prm.authorization_servers[0]}`);
  assert(as.code_challenge_methods_supported?.includes("S256"), "sin S256");
  assert(as.registration_endpoint, "sin registration_endpoint (¿DCR desactivado?)");
  assert(as.token_endpoint_auth_methods_supported?.includes("none"), "no admite clientes públicos");
});

await paso("registro dinámico de un cliente público (como Claude/ChatGPT)", async () => {
  const r = await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Asistente E2E (ficticio)", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) });
  client = await r.json();
  assert(r.status === 201 || r.status === 200, `DCR ${r.status} ${JSON.stringify(client)}`);
  assert(client.client_id, "sin client_id");
});

await paso("cliente A (habilitado): consentimiento → código → token con client_id y session_id", async () => {
  tokenA = await login(A);
  const f = await autorizar(as, client, tokenA);
  assert(f.info.estado === "pedir", `acceso: ${JSON.stringify(f.info)}`);
  assert(f.decision.status === 200, `autorizar: ${JSON.stringify(f.decision)}`);
  const back = new URL(f.decision.redirect_url);
  assert(back.origin + back.pathname === REDIRECT, `vuelve a ${back}`);
  assert(back.searchParams.get("state") === f.state, "state alterado");
  const code = back.searchParams.get("code");
  assert(code, "sin code");
  const mal = await canjear(as, client, code, b64url(randomBytes(32)));
  assert(mal.status >= 400, "PKCE con verificador incorrecto debería fallar");
  // El código es de un solo uso: tras el intento fallido, repetir el flujo (ya hay consentimiento previo).
  const f2 = await autorizar(as, client, tokenA);
  const url2 = f2.info.redirect_url ?? f2.decision.redirect_url;
  assert(url2, `segundo flujo: ${JSON.stringify(f2)}`);
  const tok = await canjear(as, client, new URL(url2).searchParams.get("code"), f2.verifier);
  assert(tok.status === 200 && tok.body.access_token, `token: ${tok.status} ${JSON.stringify(tok.body)}`);
  oauthA = tok.body.access_token;
  refreshA = tok.body.refresh_token;
  const c = claims(oauthA);
  assert(c.client_id === client.client_id && c.session_id && c.aud === "authenticated", `claims ${JSON.stringify(c)}`);
  const alg = JSON.parse(Buffer.from(oauthA.split(".")[0], "base64url").toString()).alg;
  assert(alg === "ES256" || alg === "RS256", `alg ${alg} (se requieren claves asimétricas)`);
});

await paso("MCP: initialize, tools/list (todas de solo lectura) y tools/call", async () => {
  const init = await mcp(oauthA, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
  assert(init.status === 200 && init.body.result?.protocolVersion, `initialize ${init.status} ${JSON.stringify(init.body)}`);
  const list = await mcp(oauthA, "tools/list");
  const tools = list.body?.result?.tools ?? [];
  assert(tools.length > 0, `tools/list ${JSON.stringify(list.body)}`);
  assert(tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false), "alguna herramienta no es de solo lectura");
  const call = await mcp(oauthA, "tools/call", { name: "listar_sesiones", arguments: {} });
  assert(call.status === 200 && !call.body.error && !call.body.result?.isError, `tools/call ${JSON.stringify(call.body)}`);
  if (!STAGING) {
    const txt = JSON.stringify(call.body.result);
    assert(!txt.includes("COMENTARIO-PRIVADO") && !txt.includes("NOTA-PRIVADA"), "se filtran comentarios o notas");
  }
});

await paso("cliente B (sin acceso): la pantalla no deja aprobar y no obtiene código", async () => {
  tokenB = await login(B);
  const f = await autorizar(as, client, tokenB);
  assert(f.info.estado === "no-permitido", `acceso B: ${JSON.stringify(f.info)}`);
  assert(f.decision.status === 403 && !f.decision.redirect_url, `autorizar B: ${JSON.stringify(f.decision)}`);
});

await paso("cliente A no puede aprobar la solicitud abierta por B (otra cuenta)", async () => {
  const verifier = b64url(randomBytes(32));
  const u = new URL(as.authorization_endpoint);
  Object.entries({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", state: "x" }).forEach(([k, v]) => u.searchParams.set(k, v));
  const id = new URL((await fetch(u, { redirect: "manual" })).headers.get("location"), APP).searchParams.get("authorization_id");
  await fetch(`${APP}/api/oauth/acceso?authorization_id=${id}`, { headers: { authorization: `Bearer ${tokenB}` } }); // B la abre
  const r = await fetch(`${APP}/api/oauth/autorizar`, { method: "POST", headers: { authorization: `Bearer ${tokenA}`, "content-type": "application/json" }, body: JSON.stringify({ authorization_id: id, decision: "aprobar" }) });
  assert(r.status === 403 || r.status === 404, `status ${r.status}`);
});

await paso("un token de asistente no sirve fuera del MCP (consentimiento ni rutas de la app)", async () => {
  const r = await fetch(`${APP}/api/oauth/autorizar`, { method: "POST", headers: { authorization: `Bearer ${oauthA}`, "content-type": "application/json" }, body: JSON.stringify({ authorization_id: "cualquiera", decision: "aprobar" }) });
  assert(r.status === 403 || r.status === 404, `autorizar ${r.status}`);
  for (const path of ["/api/me/estadisticas", "/api/oauth/estado"]) {
    const x = await fetch(`${APP}${path}`, { headers: { authorization: `Bearer ${oauthA}` } });
    assert(x.status === 403, `${path} → ${x.status}`);
  }
  // Control: la sesión normal sí entra (ruta que el mock PostgREST cubre).
  const normal = await fetch(`${APP}/api/oauth/estado`, { headers: { authorization: `Bearer ${tokenA}` } });
  assert(normal.status === 200, `sesión normal en /api/oauth/estado → ${normal.status}`);
});

await paso("API de Supabase directa con el token del asistente: solo las 3 funciones MCP", async () => {
  for (const [path, init] of [
    ["/sesiones?select=*", {}],
    ["/series_realizadas?select=*", {}],
    ["/notas_entrenador?select=*", {}],
    ["/mcp_access?select=*", {}],
    ["/rpc/get_acwr", { method: "POST", body: JSON.stringify({ p_user_id: claims(oauthA).sub }) }],
    ["/sesiones?id=eq.00000000-0000-4000-8000-000000000000", { method: "PATCH", body: JSON.stringify({ rpe: 1 }) }],
  ]) {
    const r = await rest(oauthA, path, init);
    assert(r.status === 403 || r.status === 401, `${init.method ?? "GET"} ${path} → ${r.status}`);
  }
  const ok = await rest(oauthA, "/rpc/mcp_access_ok", { method: "POST", body: "{}" });
  assert(ok.status === 200 && (await ok.json()) === true, `mcp_access_ok ${ok.status}`);
  const own = await rest(oauthA, "/rpc/mcp_mis_sesiones", { method: "POST", body: "{}" });
  assert(own.status === 200, `mcp_mis_sesiones ${own.status}`);
  const filas = await own.json();
  assert(!JSON.stringify(filas).includes("COMENTARIO"), "mcp_mis_sesiones expone comentarios");
});

await paso("la app normal no se ve afectada: la sesión de A sigue leyendo sus tablas", async () => {
  const r = await rest(tokenA, "/sesiones?select=id");
  assert(r.status === 200, `status ${r.status}`);
});

await paso("token manipulado o basura → 401", async () => {
  const [h, p] = oauthA.split(".");
  const falso = `${h}.${b64url(JSON.stringify({ ...claims(oauthA), sub: claims(tokenB).sub }))}.${oauthA.split(".")[2]}`;
  for (const t of [falso, "basura", `${h}.${p}.`]) assert((await mcp(t, "tools/list")).status === 401, `token ${t.slice(0, 12)}…`);
  assert((await mcp(tokenA, "tools/list")).status === 401, "un token de sesión normal no debería abrir el MCP");
});

await paso("desconectar desde el perfil (revokeGrant): el token y el refresh dejan de servir YA", async () => {
  const list = await fetch(`${SUPA}/auth/v1/user/oauth/grants`, { headers: { apikey: ANON, authorization: `Bearer ${tokenA}` } });
  const grants = await list.json();
  assert(list.ok && grants.some((g) => g.client?.id === client.client_id), `grants ${JSON.stringify(grants)}`);
  const del = await fetch(`${SUPA}/auth/v1/user/oauth/grants?client_id=${client.client_id}`, { method: "DELETE", headers: { apikey: ANON, authorization: `Bearer ${tokenA}` } });
  assert(del.status === 204 || del.status === 200, `revoke ${del.status}`);
  const m = await mcp(oauthA, "tools/list");
  assert(m.status === 401, `MCP tras revocar: ${m.status}`);
  const d = await rest(oauthA, "/rpc/mcp_mis_sesiones", { method: "POST", body: "{}" });
  const filas = d.ok ? await d.json() : [];
  assert(!d.ok || filas.length === 0, `API directa tras revocar: ${d.status} ${filas.length} filas`);
  const okr = await rest(oauthA, "/rpc/mcp_access_ok", { method: "POST", body: "{}" });
  assert(!okr.ok || (await okr.json()) === false, "mcp_access_ok sigue en true tras revocar");
  const rr = await fetch(as.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshA, client_id: client.client_id }) });
  assert(rr.status >= 400, `refresh tras revocar: ${rr.status}`);
});

// ---------- informe ----------
console.log(`\nConformidad OAuth/MCP (${STAGING ? `staging ${APP}` : "local, Supabase simulado"})`);
console.log(resultados.join("\n"));
console.log(fallos ? `\n${fallos} fallo(s)` : "\nTodo correcto");
if (fallos && app) console.log("\n--- log de la app (final) ---\n" + appLog.slice(-3000));
app?.kill();
await mock?.close();
process.exit(fallos ? 1 : 0);
