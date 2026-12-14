// Supabase simulado para la prueba de conformidad OAuth/MCP (solo local).
// GoTrue: password grant, /user, JWKS ES256, metadatos RFC 8414 / OIDC,
//   registro dinámico (DCR), /oauth/authorize con PKCE, detalles y
//   consentimiento, /oauth/token (código y refresh), grants del usuario.
// PostgREST: /rest/v1 sobre PGlite con las migraciones reales, rol y claims
//   del JWT, request.path y la función de pre-request (como db_pre_request).
// Imita el comportamiento documentado del servidor OAuth 2.1 (beta) de
// Supabase; lo que no está documentado se indica como SUPUESTO.
// Datos 100 % ficticios.
import { createServer } from "node:http";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { SignJWT, jwtVerify, exportJWK, generateKeyPair, createLocalJWKSet } from "jose";
import { createPgSupabase, PG_IDS } from "../helpers/pgFixture.mjs";

export const MOCK_PORT = 54321;
export const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;
export const ANON_KEY = "mock-anon-key";
export const SERVICE_KEY = "mock-service-role-key";
export const USERS = {
  a: { id: PG_IDS.a, email: "cliente.a@example.test", password: "clave-ficticia-a" },
  b: { id: PG_IDS.b, email: "cliente.b@example.test", password: "clave-ficticia-b" },
};
const ISS = `${MOCK_URL}/auth/v1`;
const b64url = (buf) => Buffer.from(buf).toString("base64url");

/**
 * @param {{ siteUrl: string; consentPath?: string; habilitados?: string[] }} opts
 *   habilitados: user_ids con acceso MCP vigente (sin asistentes vinculados).
 */
export async function startOAuthMock(opts) {
  const db = await createPgSupabase();
  for (const id of opts.habilitados ?? []) {
    await db.query("insert into public.mcp_access (user_id, enabled, expires_at) values ($1, true, now() + interval '90 days')", [id]);
  }
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: "mock-es256", alg: "ES256", use: "sig" };
  const jwks = createLocalJWKSet({ keys: [jwk] });

  const clients = new Map(); // client_id → registro DCR
  const authorizations = new Map(); // authorization_id → solicitud
  const codes = new Map(); // code → { authz, userId }
  const grants = new Map(); // `${userId}:${clientId}` → { scopes, granted_at, revoked }
  const sessionClient = new Map(); // session_id → client_id (null = sesión de la app)
  const refresh = new Map(); // refresh_token → session_id
  const log = [];

  async function newSession(userId, clientId) {
    const sid = randomUUID();
    await db.query("insert into auth.sessions (id, user_id) values ($1, $2)", [sid, userId]);
    sessionClient.set(sid, clientId);
    return sid;
  }
  async function issue(userId, sid, clientId) {
    const user = Object.values(USERS).find((u) => u.id === userId);
    const claims = { sub: userId, role: "authenticated", email: user?.email, session_id: sid, aal: "aal1", is_anonymous: false };
    if (clientId) claims.client_id = clientId;
    const access_token = await new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", kid: jwk.kid, typ: "JWT" })
      .setIssuer(ISS)
      .setAudience("authenticated")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    const rt = b64url(randomBytes(24));
    refresh.set(rt, sid);
    return { access_token, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: rt, user: publicUser(userId) };
  }
  const publicUser = (id) => {
    const u = Object.values(USERS).find((x) => x.id === id);
    return { id, aud: "authenticated", role: "authenticated", email: u?.email ?? null, app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
  };
  /** JWT válido y con sesión viva (como GoTrue /user). */
  async function userFrom(req) {
    const t = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    try {
      const { payload } = await jwtVerify(t, jwks, { issuer: ISS, audience: "authenticated" });
      const r = await db.query("select 1 from auth.sessions where id = $1 and user_id = $2 and (not_after is null or not_after > now())", [payload.session_id, payload.sub]);
      return r.rows.length ? payload : null;
    } catch {
      return null;
    }
  }

  const metadata = () => ({
    issuer: ISS,
    authorization_endpoint: `${ISS}/oauth/authorize`,
    token_endpoint: `${ISS}/oauth/token`,
    registration_endpoint: `${ISS}/oauth/clients/register`,
    jwks_uri: `${ISS}/.well-known/jwks.json`,
    userinfo_endpoint: `${ISS}/oauth/userinfo`,
    scopes_supported: ["openid", "profile", "email", "phone", "offline_access"],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256", "plain"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["ES256"],
  });

  const okRedirect = (u) => {
    try {
      const x = new URL(u);
      if (x.hash) return false;
      return x.protocol === "https:" || (x.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(x.hostname));
    } catch {
      return false;
    }
  };
  const withParams = (base, params) => {
    const u = new URL(base);
    for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
    return u.toString();
  };

  async function issueCodeRedirect(authz, userId) {
    const code = b64url(randomBytes(24));
    codes.set(code, { authz, userId, exp: Date.now() + 10 * 60_000 });
    authz.status = "approved";
    return withParams(authz.redirect_uri, { code, state: authz.state });
  }

  // ---------- PostgREST ----------
  async function rest(req, res, url, body) {
    const key = req.headers.apikey;
    if (key !== ANON_KEY && key !== SERVICE_KEY) return send(res, 401, { message: "Invalid API key" });
    const bearer = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    let claims = null;
    let role = "anon";
    if (bearer === SERVICE_KEY) {
      claims = { role: "service_role" };
      role = "service_role";
    } else if (bearer && bearer !== ANON_KEY) {
      try {
        claims = (await jwtVerify(bearer, jwks, { issuer: ISS })).payload;
        role = "authenticated";
      } catch {
        return send(res, 401, { code: "PGRST301", message: "JWT inválido" });
      }
    }
    const path = url.pathname.slice("/rest/v1".length);
    const ident = /^[a-z_][a-z0-9_]*$/;
    try {
      const out = await db.transaction(async (tx) => {
        await tx.query("select set_config('request.jwt.claims', $1, true), set_config('request.path', $2, true), set_config('request.method', $3, true)", [claims ? JSON.stringify(claims) : "", path, req.method]);
        await tx.exec(`set local role ${role}`);
        await tx.query("select public.mcp_pre_request()");
        const rpc = path.match(/^\/rpc\/([a-z_][a-z0-9_]*)$/);
        if (rpc && (req.method === "POST" || req.method === "GET")) {
          const args = req.method === "POST" ? body ?? {} : Object.fromEntries(url.searchParams);
          const names = Object.keys(args);
          if (!names.every((n) => ident.test(n))) throw Object.assign(new Error("bad arg"), { code: "PGRST100" });
          const call = `public.${rpc[1]}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`;
          const set = await tx.query("select p.proretset from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1 limit 1", [rpc[1]]);
          if (!set.rows.length) throw Object.assign(new Error("función no encontrada"), { code: "PGRST202" });
          const vals = names.map((n) => args[n]);
          if (set.rows[0].proretset) return (await tx.query(`select * from ${call}`, vals)).rows;
          return (await tx.query(`select ${call} as r`, vals)).rows[0]?.r ?? null;
        }
        const tbl = path.match(/^\/([a-z_][a-z0-9_]*)$/);
        if (!tbl) throw Object.assign(new Error("ruta no soportada por el mock"), { code: "PGRST000" });
        const cols = (url.searchParams.get("select") ?? "*").split(",").map((c) => c.trim());
        if (!cols.every((c) => c === "*" || ident.test(c))) throw Object.assign(new Error("select no soportado"), { code: "PGRST100" });
        const where = [];
        const vals = [];
        for (const [k, v] of url.searchParams) {
          if (["select", "limit", "order", "on_conflict"].includes(k)) continue;
          if (!ident.test(k) || !v.startsWith("eq.")) throw Object.assign(new Error("filtro no soportado"), { code: "PGRST100" });
          vals.push(v.slice(3));
          where.push(`${k} = $${vals.length}`);
        }
        const w = where.length ? ` where ${where.join(" and ")}` : "";
        const sel = cols.join(", ");
        if (req.method === "GET") return (await tx.query(`select ${sel} from public.${tbl[1]}${w}`, vals)).rows;
        if (req.method === "PATCH") {
          const sets = Object.keys(body ?? {});
          if (!sets.every((c) => ident.test(c))) throw Object.assign(new Error("columna no válida"), { code: "PGRST100" });
          const sv = sets.map((c) => body[c]);
          const assign = sets.map((c, i) => `${c} = $${vals.length + i + 1}`).join(", ");
          return (await tx.query(`update public.${tbl[1]} set ${assign}${w} returning ${sel}`, [...vals, ...sv])).rows;
        }
        if (req.method === "DELETE") return (await tx.query(`delete from public.${tbl[1]}${w} returning ${sel}`, vals)).rows;
        if (req.method === "POST") {
          const rowsIn = Array.isArray(body) ? body : [body];
          const out = [];
          for (const r of rowsIn) {
            const cs = Object.keys(r);
            if (!cs.every((c) => ident.test(c))) throw Object.assign(new Error("columna no válida"), { code: "PGRST100" });
            out.push(...(await tx.query(`insert into public.${tbl[1]} (${cs.join(", ")}) values (${cs.map((_, i) => `$${i + 1}`).join(", ")}) returning ${sel}`, cs.map((c) => r[c]))).rows);
          }
          return out;
        }
        throw Object.assign(new Error("método no soportado"), { code: "PGRST000" });
      });
      const wantsObject = (req.headers.accept ?? "").includes("vnd.pgrst.object");
      if (wantsObject) {
        if (!Array.isArray(out) || out.length !== 1) return send(res, 406, { code: "PGRST116", message: `${Array.isArray(out) ? out.length : 0} filas` });
        return send(res, 200, out[0]);
      }
      return send(res, 200, out);
    } catch (e) {
      if (e.code === "PGRST") {
        const m = JSON.parse(e.message);
        const d = JSON.parse(e.detail ?? "{}");
        return send(res, d.status ?? 400, m);
      }
      if (e.code === "42501") return send(res, 403, { code: e.code, message: e.message });
      if (e.code === "PGRST202") return send(res, 404, { code: e.code, message: e.message });
      return send(res, 400, { code: e.code ?? "XX000", message: e.message });
    }
  }

  // ---------- GoTrue ----------
  async function auth(req, res, url, body, form) {
    const p = url.pathname;
    if (p === "/auth/v1/.well-known/jwks.json") return send(res, 200, { keys: [jwk] });
    if (p === "/auth/v1/.well-known/oauth-authorization-server" || p === "/auth/v1/.well-known/openid-configuration") return send(res, 200, metadata());
    if (p === "/auth/v1/token" && url.searchParams.get("grant_type") === "password") {
      const u = Object.values(USERS).find((x) => x.email === body?.email && x.password === body?.password);
      if (!u) return send(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials" });
      return send(res, 200, await issue(u.id, await newSession(u.id, null), null));
    }
    if (p === "/auth/v1/user" && req.method === "GET") {
      const c = await userFrom(req);
      return c ? send(res, 200, publicUser(c.sub)) : send(res, 403, { code: "session_not_found", message: "Session from session_id claim in JWT does not exist" });
    }
    if (p === "/auth/v1/oauth/clients/register" && req.method === "POST") {
      const uris = body?.redirect_uris;
      if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10 || !uris.every(okRedirect)) return send(res, 400, { error: "invalid_redirect_uri" });
      const method = body.token_endpoint_auth_method ?? "client_secret_basic";
      const c = { client_id: randomUUID(), client_name: String(body.client_name ?? "Cliente"), redirect_uris: uris, token_endpoint_auth_method: method, client_type: method === "none" ? "public" : "confidential", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], client_id_issued_at: Math.floor(Date.now() / 1000) };
      if (method !== "none") c.client_secret = b64url(randomBytes(24));
      clients.set(c.client_id, c);
      log.push(`dcr ${c.client_name}`);
      return send(res, 201, c);
    }
    if (p === "/auth/v1/oauth/authorize" && req.method === "GET") {
      const q = Object.fromEntries(url.searchParams);
      const c = clients.get(q.client_id);
      if (!c) return send(res, 400, { error: "invalid_client" });
      if (!c.redirect_uris.includes(q.redirect_uri)) return send(res, 400, { error: "invalid_request", error_description: "redirect_uri no registrada" });
      if (q.response_type !== "code" || q.code_challenge_method !== "S256" || !q.code_challenge) return res.writeHead(302, { location: withParams(q.redirect_uri, { error: "invalid_request", state: q.state }) }).end();
      if (q.resource && (/#|\?/.test(q.resource) || !/^https?:\/\//.test(q.resource))) return res.writeHead(302, { location: withParams(q.redirect_uri, { error: "invalid_request", state: q.state }) }).end();
      const id = b64url(randomBytes(16));
      authorizations.set(id, { id, client: c, redirect_uri: q.redirect_uri, state: q.state, challenge: q.code_challenge, scope: q.scope || "email", resource: q.resource ?? null, userId: null, status: "pending" });
      return res.writeHead(302, { location: `${opts.siteUrl}${opts.consentPath ?? "/oauth/consent"}?authorization_id=${id}` }).end();
    }
    const det = p.match(/^\/auth\/v1\/oauth\/authorizations\/([A-Za-z0-9_-]+)(\/consent)?$/);
    if (det) {
      const c = await userFrom(req);
      if (!c) return send(res, 401, { code: "no_authorization", message: "Sesión requerida" });
      if (c.client_id) return send(res, 403, { code: "forbidden", message: "SUPUESTO: un token OAuth no puede decidir consentimientos" });
      const a = authorizations.get(det[1]);
      if (!a || a.status !== "pending" || (a.userId && a.userId !== c.sub)) return send(res, 404, { code: "not_found", message: "authorization not found" });
      a.userId = c.sub;
      if (!det[2] && req.method === "GET") {
        const g = grants.get(`${c.sub}:${a.client.client_id}`);
        if (g && !g.revoked) return send(res, 200, { redirect_url: await issueCodeRedirect(a, c.sub) });
        return send(res, 200, { authorization_id: a.id, redirect_uri: a.redirect_uri, client: { id: a.client.client_id, name: a.client.client_name, uri: "", logo_uri: "" }, user: { id: c.sub, email: c.email }, scope: a.scope });
      }
      if (det[2] && req.method === "POST") {
        if (body?.action === "approve") {
          grants.set(`${c.sub}:${a.client.client_id}`, { scopes: a.scope.split(" "), granted_at: new Date().toISOString(), revoked: false });
          log.push(`approve ${a.client.client_name}`);
          return send(res, 200, { redirect_url: await issueCodeRedirect(a, c.sub) });
        }
        if (body?.action === "deny") {
          a.status = "denied";
          return send(res, 200, { redirect_url: withParams(a.redirect_uri, { error: "access_denied", state: a.state }) });
        }
        return send(res, 400, { code: "validation_failed" });
      }
    }
    if (p === "/auth/v1/oauth/token" && req.method === "POST") {
      const f = form ?? {};
      const c = clients.get(f.client_id);
      if (!c) return send(res, 401, { error: "invalid_client" });
      if (f.grant_type === "authorization_code") {
        const entry = codes.get(f.code);
        codes.delete(f.code); // un solo uso
        if (!entry || entry.exp < Date.now() || entry.authz.client.client_id !== c.client_id || entry.authz.redirect_uri !== f.redirect_uri) return send(res, 400, { error: "invalid_grant" });
        const s256 = b64url(createHash("sha256").update(String(f.code_verifier ?? "")).digest());
        if (s256 !== entry.authz.challenge) return send(res, 400, { error: "invalid_grant", error_description: "PKCE" });
        if (f.resource && f.resource !== entry.authz.resource) return send(res, 400, { error: "invalid_target" });
        const sid = await newSession(entry.userId, c.client_id);
        return send(res, 200, { ...(await issue(entry.userId, sid, c.client_id)), scope: entry.authz.scope });
      }
      if (f.grant_type === "refresh_token") {
        const sid = refresh.get(f.refresh_token);
        refresh.delete(f.refresh_token); // rotación
        if (!sid || sessionClient.get(sid) !== c.client_id) return send(res, 400, { error: "invalid_grant" });
        const r = await db.query("select user_id from auth.sessions where id = $1", [sid]);
        if (!r.rows.length) return send(res, 400, { error: "invalid_grant" });
        return send(res, 200, await issue(r.rows[0].user_id, sid, c.client_id));
      }
      return send(res, 400, { error: "unsupported_grant_type" });
    }
    if (p === "/auth/v1/user/oauth/grants") {
      const c = await userFrom(req);
      if (!c || c.client_id) return send(res, 401, { code: "no_authorization" });
      if (req.method === "GET") {
        const out = [...grants.entries()].filter(([k, g]) => k.startsWith(`${c.sub}:`) && !g.revoked).map(([k, g]) => {
          const cl = clients.get(k.split(":")[1]);
          return { client: { id: cl.client_id, name: cl.client_name, uri: "", logo_uri: "" }, scopes: g.scopes, granted_at: g.granted_at };
        });
        return send(res, 200, out);
      }
      if (req.method === "DELETE") {
        const cid = url.searchParams.get("client_id");
        const g = grants.get(`${c.sub}:${cid}`);
        if (!g) return send(res, 404, { code: "not_found" });
        g.revoked = true;
        for (const [sid, cl] of sessionClient) if (cl === cid) await db.query("delete from auth.sessions where id = $1 and user_id = $2", [sid, c.sub]);
        log.push(`revoke ${cid}`);
        return res.writeHead(204).end();
      }
    }
    return send(res, 404, { code: "not_found", message: `mock: ${req.method} ${p}` });
  }

  function send(res, status, json) {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(json));
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, MOCK_URL);
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body = null;
    let form = null;
    if ((req.headers["content-type"] ?? "").includes("application/x-www-form-urlencoded")) form = Object.fromEntries(new URLSearchParams(raw));
    else if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        return send(res, 400, { message: "JSON no válido" });
      }
    }
    try {
      if (url.pathname === "/.well-known/oauth-authorization-server/auth/v1") return send(res, 200, metadata());
      if (url.pathname.startsWith("/rest/v1/")) return await rest(req, res, url, body);
      if (url.pathname.startsWith("/auth/v1/")) return await auth(req, res, url, body, form);
      send(res, 404, { message: "mock: ruta desconocida" });
    } catch (e) {
      send(res, 500, { message: String(e?.message ?? e) });
    }
  });
  await new Promise((r) => server.listen(MOCK_PORT, "127.0.0.1", r));
  return { db, log, close: () => new Promise((r) => server.close(r)) };
}
