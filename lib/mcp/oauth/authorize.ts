import { CODE_TTL, IMPORT_SCOPE, SCOPE, type McpConfig } from "../config";
import { esClientIdUrl, resolverCimd } from "./cimd";
import type { OAuthStore } from "./store";
import { asistenteDeRetorno, isChallenge, newSecret, PREFIX, sha256hex } from "./util";

/**
 * Solicitud de autorización (RFC 6749 §4.1 + PKCE + RFC 8707 + RFC 9207).
 * Se valida en el SERVIDOR dos veces: al pintar la pantalla y al decidir.
 *
 * Errores con el cliente o el retorno → se muestran, NUNCA se redirige
 * (evita redirecciones abiertas). El resto → se devuelven al asistente.
 */
export const PARAMS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "scope", "resource"] as const;
export type Params = Partial<Record<(typeof PARAMS)[number], string>>;

export type Solicitud = {
  clientId: string;
  /** Nombre VERIFICADO del asistente (por su retorno), no el que declara */
  asistente: string;
  redirectUri: string;
  challenge: string;
  scope: string;
  resource: string;
  state: string | null;
};

export type Validacion = { ok: true; s: Solicitud } | { ok: false; redirect_url: string } | { ok: false; error: string };

export function paramsDe(src: URLSearchParams | Record<string, unknown>): Params {
  const out: Params = {};
  for (const k of PARAMS) {
    const v = src instanceof URLSearchParams ? src.get(k) : src[k];
    if (typeof v === "string" && v.length <= 2048) out[k] = v;
  }
  return out;
}

/** El recurso que pide el asistente debe ser ESTE MCP (se tolera la barra final). */
export const mismoRecurso = (r: string, cfg: McpConfig) => r.replace(/\/+$/, "") === cfg.resource;

function volver(redirectUri: string, cfg: McpConfig, q: Record<string, string | null>) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(q)) if (v != null) u.searchParams.set(k, v);
  u.searchParams.set("iss", cfg.issuer);
  return u.toString();
}

export async function validarSolicitud(p: Params, cfg: McpConfig, store: OAuthStore, fetchImpl?: typeof fetch): Promise<Validacion> {
  const clientId = p.client_id ?? "";
  if (!clientId || clientId.length > 500) return { ok: false, error: "Falta la aplicación que pide acceso." };
  let cliente;
  if (esClientIdUrl(clientId)) {
    const r = await resolverCimd(clientId, cfg, store, fetchImpl);
    if (!r.ok) return { ok: false, error: r.error };
    cliente = r.cliente;
  } else {
    cliente = await store.leerCliente(clientId);
    if (!cliente || cliente.tipo !== "dcr") return { ok: false, error: "Aplicación no registrada. Vuelve a añadir el conector desde el asistente." };
  }
  const redirectUri = p.redirect_uri ?? (cliente.redirect_uris.length === 1 ? cliente.redirect_uris[0] : "");
  if (!redirectUri || !cliente.redirect_uris.includes(redirectUri)) return { ok: false, error: "Dirección de retorno no válida." };
  const asistente = asistenteDeRetorno(redirectUri, cfg);
  if (!asistente) return { ok: false, error: "Aplicación no admitida." };

  const state = p.state ?? null;
  const err = (error: string, desc: string) => ({ ok: false as const, redirect_url: volver(redirectUri, cfg, { error, error_description: desc, state }) });
  if (p.response_type !== "code") return err("unsupported_response_type", "Solo response_type=code");
  if (p.code_challenge_method !== "S256" || !isChallenge(p.code_challenge)) return err("invalid_request", "PKCE S256 obligatorio");
  if (p.resource && !mismoRecurso(p.resource, cfg)) return err("invalid_target", "Recurso desconocido");
  const wantsImport = (p.scope ?? "").split(/\s+/).includes(IMPORT_SCOPE);
  if (wantsImport && !cfg.importUsers?.size) return err("invalid_scope", "Importación no disponible");
  return { ok: true, s: { clientId: cliente.client_id, asistente, redirectUri, challenge: p.code_challenge, scope: wantsImport ? `${SCOPE} ${IMPORT_SCOPE}` : SCOPE, resource: cfg.resource, state } };
}

/** Tras el consentimiento: código de un solo uso, ligado a usuario, cliente, retorno y PKCE. */
export async function emitirCodigo(s: Solicitud, userId: string, cfg: McpConfig, store: OAuthStore): Promise<{ ok: true; redirect_url: string } | { ok: false; error: string }> {
  const code = newSecret(PREFIX.code);
  const r = await store.crearCodigo({ codeHash: sha256hex(code), userId, clientId: s.clientId, redirectUri: s.redirectUri, challenge: s.challenge, scope: s.scope, resource: s.resource, ttl: CODE_TTL });
  if (!r.ok) return { ok: false, error: r.error === "sin_acceso" ? "Tu cuenta no tiene habilitado el acceso para asistentes." : "No se pudo completar la autorización." };
  return { ok: true, redirect_url: volver(s.redirectUri, cfg, { code, state: s.state }) };
}

export const denegar = (s: Solicitud, cfg: McpConfig) => volver(s.redirectUri, cfg, { error: "access_denied", error_description: "El usuario ha denegado el acceso", state: s.state });
