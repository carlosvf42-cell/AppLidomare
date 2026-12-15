// Supabase simulado para pruebas locales de recorridos (NO producción).
// Implementa lo mínimo de GoTrue (/auth/v1) y PostgREST (/rest/v1) que usa
// la app. Datos 100% ficticios (example.test). Sin red externa.
import http from "node:http";
import { randomUUID } from "node:crypto";

export const IDS = {
  trainer: "11111111-1111-4111-8111-111111111111",
  clientA: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  clientB: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  outsider: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  nuevo: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};

export const FIX = {
  entA: "ea000000-0000-4000-8000-00000000000a",
  bfA: "bf000000-0000-4000-8000-00000000000a",
  efA: "ef000000-0000-4000-8000-00000000000a",
  catPress: "ca000000-0000-4000-8000-000000000001",
  sesA1: "5a000000-0000-4000-8000-000000000001",
  sesA2: "5a000000-0000-4000-8000-000000000002",
  sesB1: "5b000000-0000-4000-8000-000000000001",
};

export function createWorld(trainerEmail) {
  const now = new Date().toISOString();
  const users = [
    { id: IDS.trainer, email: trainerEmail, email_confirmed_at: now, last_sign_in_at: now, created_at: now, user_metadata: { full_name: "Coach Ficticio" } },
    { id: IDS.clientA, email: "cliente.a@example.test", email_confirmed_at: now, last_sign_in_at: now, created_at: now, user_metadata: { full_name: "Cliente A" } },
    { id: IDS.clientB, email: "cliente.b@example.test", email_confirmed_at: now, last_sign_in_at: now, created_at: now, user_metadata: { full_name: "Cliente B" } },
    { id: IDS.outsider, email: "otro@example.test", email_confirmed_at: now, last_sign_in_at: now, created_at: now, user_metadata: { full_name: "Otro" } },
    { id: IDS.nuevo, email: "nuevo@example.test", email_confirmed_at: now, last_sign_in_at: null, created_at: now, user_metadata: {} },
  ];
  const tokens = new Map([
    ["tok-trainer", IDS.trainer],
    ["tok-a", IDS.clientA],
    ["tok-b", IDS.clientB],
    ["tok-out", IDS.outsider],
    ["tok-nuevo", IDS.nuevo],
  ]);
  const perfil = (id, af) => ({ user_id: id, is_antifragil: af, fecha_nacimiento: "1990-01-01", peso_kg: 70, altura_cm: 175 });
  const tables = {
    user_profiles: [perfil(IDS.clientA, true), perfil(IDS.clientB, true), perfil(IDS.outsider, false)],
    sesiones: [
      { id: "51515151-5151-4515-8515-515151515151", user_id: IDS.clientA, entreno_id: "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1", origen: "admin", completada: false, fecha: "2026-12-10", created_at: new Date(Date.now() - 10 * 60_000).toISOString() },
      // Huérfana antigua (entreno abandonado): no debe mostrar «Reanudar».
      { id: "52525252-5252-4525-8525-525252525252", user_id: IDS.clientB, entreno_id: "e3e3e3e3-e3e3-4e3e-8e3e-e3e3e3e3e3e3", origen: "admin", completada: false, fecha: "2026-10-01", created_at: "2026-10-01T10:00:00Z" },
      // Históricos ficticios (completados) para estadísticas e histórico en vivo.
      { id: FIX.sesA1, user_id: IDS.clientA, entreno_id: FIX.entA, origen: "admin", completada: true, fecha: "2026-11-02", duracion_minutos: 60, rpe: 7, created_at: "2026-11-02T10:00:00Z" },
      { id: FIX.sesA2, user_id: IDS.clientA, entreno_id: FIX.entA, origen: "admin", completada: true, fecha: "2026-11-09", duracion_minutos: 55, rpe: 8, created_at: "2026-11-09T10:00:00Z" },
      { id: FIX.sesB1, user_id: IDS.clientB, entreno_id: null, origen: "usuario", completada: true, fecha: "2026-11-10", duracion_minutos: 40, rpe: 6, created_at: "2026-11-10T10:00:00Z" },
    ],
    entrenos_antifragil: [
      { id: "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1", user_id: IDS.clientA, nombre: "Abierto", estado: "programado", created_at: "2026-12-10T09:00:00Z" },
      { id: FIX.entA, user_id: IDS.clientA, nombre: "Torso", estado: "completado", created_at: "2026-11-01T09:00:00Z" },
      { id: "e3e3e3e3-e3e3-4e3e-8e3e-e3e3e3e3e3e3", user_id: IDS.clientB, nombre: "Abandonado", estado: "programado", created_at: "2026-10-01T09:00:00Z" },
    ],
    bloques_fuerza: [{ id: FIX.bfA, entreno_id: FIX.entA, orden: 0, nombre: null, nota_admin: null }],
    ejercicios_fuerza: [{ id: FIX.efA, bloque_id: FIX.bfA, orden: 0, ejercicio_id: FIX.catPress, nombre_ejercicio: "Press banca", series_objetivo: 3, reps_objetivo: 8 }],
    ejercicios: [{ id: FIX.catPress, nombre: "Press banca", grupo_muscular: "Pecho" }],
    series_realizadas: [
      { id: "r1", sesion_id: FIX.sesA1, ejercicio_catalogo_id: FIX.catPress, numero_serie: 1, peso: 60, repeticiones: 8, completada: true },
      { id: "r2", sesion_id: FIX.sesA2, ejercicio_catalogo_id: FIX.catPress, numero_serie: 1, peso: 65, repeticiones: 6, completada: true },
      { id: "r3", sesion_id: FIX.sesA2, ejercicio_catalogo_id: FIX.catPress, numero_serie: 2, peso: 70, repeticiones: 2, completada: false },
      { id: "rb", sesion_id: FIX.sesB1, ejercicio_catalogo_id: FIX.catPress, numero_serie: 1, peso: 120, repeticiones: 3, completada: true },
    ],
  };
  return { users, tokens, tables, links: [], verifyTokens: new Map() };
}

// CORS abierto: solo para que el navegador local (pruebas visuales) hable con el mock.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS,HEAD",
  "access-control-expose-headers": "content-range",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...CORS, ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

function parseFilters(url) {
  const filters = [];
  for (const [k, v] of url.searchParams) {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(k)) continue;
    const m = v.match(/^(eq|neq|in|is|gte|lte)\.(.*)$/);
    if (!m) continue;
    const [, op, raw] = m;
    filters.push((r) => {
      const val = r[k];
      const norm = (x) => (x === "true" ? true : x === "false" ? false : x === "null" ? null : x);
      if (op === "eq") return String(val) === raw || val === norm(raw);
      if (op === "neq") return String(val) !== raw;
      if (op === "is") return (val ?? null) === norm(raw);
      if (op === "in") return raw.replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/"/g, "")).includes(String(val));
      if (op === "gte") return String(val) >= raw;
      if (op === "lte") return String(val) <= raw;
      return true;
    });
  }
  return filters;
}

function userFromAuth(world, req) {
  const h = req.headers.authorization ?? "";
  const tok = h.replace(/^Bearer\s+/i, "");
  const id = world.tokens.get(tok);
  return id ? world.users.find((u) => u.id === id) : null;
}

function session(world, user, token) {
  return {
    access_token: token,
    refresh_token: `r-${token}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user,
  };
}

export function startMock(world, port = 54321) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    let body = "";
    for await (const chunk of req) body += chunk;
    const json = body ? JSON.parse(body) : {};
    const p = url.pathname;
    world.log?.push(`${req.method} ${p}`);
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      return res.end();
    }

    // ── GoTrue ──
    if (p === "/auth/v1/user" && req.method === "GET") {
      const u = userFromAuth(world, req);
      return u ? send(res, 200, u) : send(res, 401, { code: 401, msg: "invalid JWT" });
    }
    if (p === "/auth/v1/user" && req.method === "PUT") {
      const u = userFromAuth(world, req);
      return u ? send(res, 200, u) : send(res, 401, { msg: "invalid JWT" });
    }
    if (p === "/auth/v1/verify" && req.method === "POST") {
      const id = world.verifyTokens.get(json.token_hash);
      if (!id) return send(res, 403, { code: 403, error_code: "otp_expired", msg: "Email link is invalid or has expired" });
      world.verifyTokens.delete(json.token_hash);
      const user = world.users.find((u) => u.id === id);
      const tok = `tok-${randomUUID()}`;
      world.tokens.set(tok, id);
      return send(res, 200, session(world, user, tok));
    }
    if (p === "/auth/v1/logout") return send(res, 204);
    if (p === "/auth/v1/admin/generate_link" && req.method === "POST") {
      const email = String(json.email).toLowerCase();
      let user = world.users.find((u) => u.email === email);
      if (json.type === "invite" && user?.email_confirmed_at && user.last_sign_in_at) {
        return send(res, 422, { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" });
      }
      if (json.type === "recovery" && !user) return send(res, 404, { code: 404, error_code: "user_not_found", msg: "User not found" });
      if (!user) {
        user = { id: randomUUID(), email, email_confirmed_at: null, last_sign_in_at: null, created_at: new Date().toISOString(), user_metadata: {} };
        world.users.push(user);
      }
      const hashed_token = `hash_${randomUUID().replace(/-/g, "")}`;
      world.verifyTokens.set(hashed_token, user.id);
      world.links.push({ type: json.type, email, hashed_token, redirect_to: url.searchParams.get("redirect_to") ?? json.redirect_to });
      return send(res, 200, { ...user, action_link: "https://auth.example.test/verify", hashed_token, verification_type: json.type, redirect_to: json.redirect_to, email_otp: "000000" });
    }
    if (p === "/auth/v1/admin/users" && req.method === "GET") {
      const page = Number(url.searchParams.get("page") ?? 1);
      const per = Number(url.searchParams.get("per_page") ?? 50);
      return send(res, 200, { users: world.users.slice((page - 1) * per, page * per), aud: "authenticated" });
    }
    const mUser = p.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/);
    if (mUser) {
      const u = world.users.find((x) => x.id === mUser[1]);
      if (req.method === "DELETE") {
        world.users = world.users.filter((x) => x.id !== mUser[1]);
        return send(res, 200, {});
      }
      return u ? send(res, 200, u) : send(res, 404, { msg: "User not found" });
    }

    // ── PostgREST: RPC (solo si la prueba aporta world.rpc, p. ej. PGlite con la migración del MCP) ──
    // Como PostgREST: el rol sale de la clave; cualquier otro Bearer que no
    // sea un JWT conocido (p. ej. una credencial lmat_ del MCP) → 401.
    const mRpc = p.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (mRpc && world.rpc && req.method === "POST") {
      const bearer = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      const role = bearer === world.serviceKey ? "service_role" : world.tokens.has(bearer) ? "authenticated" : bearer === world.anonKey || !bearer ? "anon" : null;
      if (!role) return send(res, 401, { code: "PGRST301", message: "JWT could not be decoded" });
      try {
        return send(res, 200, await world.rpc(mRpc[1], json, role));
      } catch (e) {
        const code = e.code === "42501" ? 401 : e.code === "PGRST202" ? 404 : 400;
        return send(res, code, { code: e.code ?? "XX000", message: e.message });
      }
    }
    // ── PostgREST ──
    const mRest = p.match(/^\/rest\/v1\/([a-z_]+)$/);
    if (mRest) {
      const t = (world.tables[mRest[1]] ??= []);
      const filters = parseFilters(url);
      const match = (r) => filters.every((f) => f(r));
      const wantsObject = (req.headers.accept ?? "").includes("vnd.pgrst.object");
      const reply = (rows) => {
        if (wantsObject) {
          if (rows.length !== 1) return send(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" });
          return send(res, 200, rows[0]);
        }
        return send(res, 200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` });
      };
      if (req.method === "GET" || req.method === "HEAD") return reply(t.filter(match));
      if (req.method === "POST") {
        const rows = Array.isArray(json) ? json : [json];
        const conflict = url.searchParams.get("on_conflict");
        const out = rows.map((r) => {
          if (conflict) {
            const keys = conflict.split(",");
            const ex = t.find((x) => keys.every((k) => x[k] === r[k]));
            if (ex) return Object.assign(ex, r);
          }
          const nr = { id: randomUUID(), created_at: new Date().toISOString(), ...r };
          t.push(nr);
          return nr;
        });
        return reply(out);
      }
      if (req.method === "PATCH") {
        const rows = t.filter(match);
        rows.forEach((r) => Object.assign(r, json));
        return reply(rows);
      }
      if (req.method === "DELETE") {
        const removed = t.filter(match);
        world.tables[mRest[1]] = t.filter((r) => !match(r));
        // Como PostgREST: con Prefer return=representation devuelve lo borrado.
        return reply((req.headers.prefer ?? "").includes("return=representation") ? removed : []);
      }
    }
    if (p.startsWith("/rest/v1/rpc/")) return send(res, 200, []);
    if (p.startsWith("/functions/v1/")) {
      world.functionCalls = (world.functionCalls ?? 0) + 1;
      return send(res, 200, {});
    }
    send(res, 404, { message: `mock: ruta no implementada ${req.method} ${p}` });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
