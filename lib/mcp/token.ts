import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { McpConfig } from "./config";

/**
 * Verificación del access token del servidor OAuth 2.1 de Supabase.
 * La identidad sale SOLO del token verificado (firma, emisor, audiencia,
 * caducidad, client_id); ninguna herramienta acepta user_id ni email.
 *
 * Supabase no admite scopes personalizados: el "scope" efectivo
 * (training:read) se comprueba en base de datos (mcp_access) en cada
 * consulta, incluido que el client_id del token sea uno que ESE usuario
 * aprobó. Aquí, en modo estático, se exige además la lista del servidor.
 */

export type McpIdentity = { sub: string; clientId: string; exp: number; sessionId: string | null };

export type VerifyResult =
  | { ok: true; identity: McpIdentity }
  | { ok: false; status: 401 | 403; error: "invalid_token" | "insufficient_scope"; description: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Supabase firma con claves asimétricas RS256 o ES256 (las HS256 no se
// publican en JWKS: con ellas este verificador rechaza todo, a propósito).
const ALGORITHMS = ["ES256", "RS256"];

let cachedJwks: { url: string; get: JWTVerifyGetKey } | null = null;
export function remoteJwks(supabaseUrl: string): JWTVerifyGetKey {
  const url = `${supabaseUrl}/auth/v1/.well-known/jwks.json`;
  if (!cachedJwks || cachedJwks.url !== url) {
    cachedJwks = { url, get: createRemoteJWKSet(new URL(url), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 }) };
  }
  return cachedJwks.get;
}

export async function verifyAccessToken(
  token: string | null,
  cfg: Pick<McpConfig, "issuer" | "allowedClientIds">,
  jwks: JWTVerifyGetKey,
  now?: Date
): Promise<VerifyResult> {
  if (!token) return { ok: false, status: 401, error: "invalid_token", description: "Falta el token" };
  if (token.length > 8192 || token.split(".").length !== 3) {
    return { ok: false, status: 401, error: "invalid_token", description: "Token mal formado" };
  }
  let payload: Record<string, unknown>;
  try {
    const r = await jwtVerify(token, jwks, {
      issuer: cfg.issuer,
      audience: "authenticated",
      algorithms: ALGORITHMS,
      requiredClaims: ["exp", "sub", "iat"],
      clockTolerance: 5,
      currentDate: now,
    });
    payload = r.payload as Record<string, unknown>;
  } catch (e) {
    const expired = e instanceof errors.JWTExpired;
    return { ok: false, status: 401, error: "invalid_token", description: expired ? "Token caducado" : "Token no válido" };
  }
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  const clientId = typeof payload.client_id === "string" ? payload.client_id : "";
  if (!UUID_RE.test(sub) || payload.role !== "authenticated" || payload.is_anonymous === true) {
    return { ok: false, status: 401, error: "invalid_token", description: "Token no válido" };
  }
  if (!clientId) {
    // Token de sesión normal de la app: no sirve para el MCP.
    return { ok: false, status: 401, error: "invalid_token", description: "Se requiere un token OAuth emitido para el MCP" };
  }
  if (cfg.allowedClientIds.length > 0 && !cfg.allowedClientIds.includes(clientId)) {
    return { ok: false, status: 403, error: "insufficient_scope", description: "Cliente OAuth no autorizado" };
  }
  return {
    ok: true,
    identity: {
      sub,
      clientId,
      exp: Number(payload.exp),
      sessionId: typeof payload.session_id === "string" ? payload.session_id : null,
    },
  };
}
