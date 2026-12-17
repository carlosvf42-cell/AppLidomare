import { ACCESS_TTL, REFRESH_TTL, SCOPE, IMPORT_SCOPE, SCOPES_SUPPORTED, scopesSupported, type McpConfig } from "../config";
import { mismoRecurso } from "./authorize";
import type { OAuthStore } from "./store";
import { asistenteDeRetorno, clientIdOf, isVerifier, newSecret, oauthError, PREFIX, readParams, sha256hex } from "./util";

/**
 * Endpoints OAuth 2.1 del MCP: token (código y renovación), registro
 * dinámico (RFC 7591) y revocación (RFC 7009). Clientes PÚBLICOS: no hay
 * secretos de cliente; PKCE y retornos exactos protegen el canje.
 */
export type OAuthDeps = { cfg: McpConfig; store: OAuthStore; rateLimit?: (key: string) => boolean };

/** Llamados por servidores (Claude, ChatGPT) o por clientes en el navegador sin cookies. */
export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization, mcp-protocol-version",
};
export const preflight = () => new Response(null, { status: 204, headers: CORS });

const withCors = (r: Response) => {
  for (const [k, v] of Object.entries(CORS)) r.headers.set(k, v);
  return r;
};
const ip = (req: Request) => (req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0] ?? "local").trim();

function tokens(scope: string) {
  const access = newSecret(PREFIX.access);
  const refresh = newSecret(PREFIX.refresh);
  return {
    access,
    refresh,
    body: (s: string) => ({ access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope: s || scope }),
  };
}

export async function handleToken(req: Request, d: OAuthDeps): Promise<Response> {
  if (!d.cfg.enabled) return Response.json({ error: "not_found" }, { status: 404 });
  if (d.rateLimit && !d.rateLimit(`token:${ip(req)}`)) return withCors(oauthError(429, "slow_down", "Demasiadas peticiones"));
  const p = await readParams(req);
  if (!p) return withCors(oauthError(400, "invalid_request", "Cuerpo no válido"));
  const clientId = clientIdOf(req, p);
  if (!clientId) return withCors(oauthError(401, "invalid_client", "Falta client_id"));
  const resource = p.resource ?? null;
  if (resource && !mismoRecurso(resource, d.cfg)) return withCors(oauthError(400, "invalid_target", "Recurso desconocido"));
  const ok = (body: unknown) => withCors(Response.json(body, { headers: { "cache-control": "no-store", pragma: "no-cache" } }));

  try {
    if (p.grant_type === "authorization_code") {
      if (!p.code?.startsWith(PREFIX.code) || !p.redirect_uri || !isVerifier(p.code_verifier)) return withCors(oauthError(400, "invalid_grant", "Código, retorno o code_verifier no válidos"));
      const t = tokens(SCOPE);
      const r = await d.store.canjearCodigo({
        codeHash: sha256hex(p.code),
        clientId,
        redirectUri: p.redirect_uri,
        verifier: p.code_verifier,
        resource: resource ? d.cfg.resource : null,
        accessHash: sha256hex(t.access),
        refreshHash: sha256hex(t.refresh),
        accessTtl: ACCESS_TTL,
        refreshTtl: REFRESH_TTL,
      });
      if (!r.ok) return withCors(oauthError(400, r.error === "invalid_target" ? "invalid_target" : "invalid_grant", "Código no válido, caducado o ya usado"));
      if (Math.random() < 0.02) void d.store.limpiar().catch(() => {});
      return ok(t.body(r.scope ?? SCOPE));
    }
    if (p.grant_type === "refresh_token") {
      if (!p.refresh_token?.startsWith(PREFIX.refresh)) return withCors(oauthError(400, "invalid_grant", "Refresh token no válido"));
      const t = tokens(SCOPE);
      const r = await d.store.refrescar({ refreshHash: sha256hex(p.refresh_token), clientId, accessHash: sha256hex(t.access), nuevoRefreshHash: sha256hex(t.refresh), accessTtl: ACCESS_TTL, refreshTtl: REFRESH_TTL });
      if (!r.ok) return withCors(oauthError(400, "invalid_grant", "Refresh token no válido, caducado o revocado"));
      return ok(t.body(r.scope ?? SCOPE));
    }
    return withCors(oauthError(400, "unsupported_grant_type", "Solo authorization_code y refresh_token"));
  } catch {
    return withCors(oauthError(500, "server_error", "Error interno"));
  }
}

export async function handleRegister(req: Request, d: OAuthDeps): Promise<Response> {
  if (!d.cfg.enabled) return Response.json({ error: "not_found" }, { status: 404 });
  if (d.rateLimit && !d.rateLimit(`register:${ip(req)}`)) return withCors(oauthError(429, "slow_down", "Demasiadas peticiones"));
  let m: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 16 * 1024) throw new Error();
    m = JSON.parse(raw);
    if (!m || typeof m !== "object" || Array.isArray(m)) throw new Error();
  } catch {
    return withCors(oauthError(400, "invalid_client_metadata", "JSON no válido"));
  }
  const uris = m.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10 || !uris.every((u) => typeof u === "string")) {
    return withCors(oauthError(400, "invalid_redirect_uri", "redirect_uris obligatorio"));
  }
  const nombres = (uris as string[]).map((u) => asistenteDeRetorno(u, d.cfg));
  if (nombres.some((n) => n === null)) return withCors(oauthError(400, "invalid_redirect_uri", "Dirección de retorno no admitida"));
  const grants = Array.isArray(m.grant_types) ? m.grant_types : ["authorization_code", "refresh_token"];
  if (!grants.every((g) => g === "authorization_code" || g === "refresh_token")) return withCors(oauthError(400, "invalid_client_metadata", "grant_types no admitido"));
  const rt = Array.isArray(m.response_types) ? m.response_types : ["code"];
  if (!rt.every((x) => x === "code")) return withCors(oauthError(400, "invalid_client_metadata", "response_types no admitido"));

  const clientId = newSecret(PREFIX.client);
  try {
    const c = await d.store.guardarCliente({ client_id: clientId, tipo: "dcr", nombre: nombres[0]!, redirect_uris: uris as string[] });
    if (!c || c.error) return withCors(oauthError(429, "slow_down", "Registro temporalmente limitado"));
  } catch {
    return withCors(oauthError(500, "server_error", "Error interno"));
  }
  return withCors(
    Response.json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: typeof m.client_name === "string" ? m.client_name.slice(0, 200) : nombres[0],
        redirect_uris: uris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: (typeof m.scope === "string" && m.scope.split(/\s+/).includes(IMPORT_SCOPE) ? scopesSupported(d.cfg) : SCOPES_SUPPORTED).join(" "),
      },
      { status: 201, headers: { "cache-control": "no-store" } }
    )
  );
}

/** RFC 7009: responde 200 siempre (no revela si el token existía). */
export async function handleRevoke(req: Request, d: OAuthDeps): Promise<Response> {
  if (!d.cfg.enabled) return Response.json({ error: "not_found" }, { status: 404 });
  const p = await readParams(req);
  if (!p?.token) return withCors(oauthError(400, "invalid_request", "Falta token"));
  if (p.token.startsWith(PREFIX.access) || p.token.startsWith(PREFIX.refresh)) {
    try {
      await d.store.revocarToken(sha256hex(p.token), clientIdOf(req, p));
    } catch {
      return withCors(oauthError(503, "temporarily_unavailable", "Inténtalo de nuevo"));
    }
  }
  return withCors(new Response(null, { status: 200, headers: { "cache-control": "no-store" } }));
}
