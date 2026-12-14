import type { SupabaseClient } from "@supabase/supabase-js";
import type { McpConfig } from "./config";
import { vigente, type AccesoMcp } from "./access";

/**
 * Consentimiento OAuth decidido en el SERVIDOR (no en el navegador):
 * 1. Los detalles de la autorización se piden a Supabase Auth con la sesión
 *    del usuario (no con un token OAuth).
 * 2. Solo se aprueba si el retorno va a un asistente permitido (o el cliente
 *    está en la lista estática) y el usuario tiene acceso vigente.
 * 3. Antes de aprobar se vincula ESE client_id a ESE usuario en mcp_access;
 *    la base de datos rechaza tokens de cualquier otro cliente.
 */

export type Detalles = {
  authorization_id: string;
  redirect_uri: string;
  scope: string;
  client: { id: string; name: string; uri?: string };
  user: { id: string };
};

export type ConsentError = { ok: false; status: 400 | 403 | 404 | 409 | 502; error: string };
type Fetch = typeof fetch;

const ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const LOCAL = new Set(["localhost", "127.0.0.1"]);

export function redirectPermitido(uri: string, hosts: string[]): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  const secure = u.protocol === "https:" || (u.protocol === "http:" && LOCAL.has(u.hostname));
  return secure && hosts.includes(u.host.toLowerCase());
}

/** Payload de un JWT YA verificado por Supabase (requireUser). Solo para leer claims. */
export function claimsSinVerificar(token: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

async function authApi(cfg: McpConfig, anonKey: string, userJwt: string, path: string, init: RequestInit, fetchImpl: Fetch) {
  const res = await fetchImpl(`${cfg.issuer}${path}`, {
    ...init,
    headers: { apikey: anonKey, Authorization: `Bearer ${userJwt}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    cache: "no-store",
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body: body as Record<string, unknown> | null };
}

export async function leerSolicitud(
  p: { cfg: McpConfig; anonKey: string; userJwt: string; userId: string; authorizationId: string; fetchImpl?: Fetch }
): Promise<{ ok: true; redirect_url: string } | { ok: true; detalles: Detalles } | ConsentError> {
  if (!p.cfg.enabled) return { ok: false, status: 404, error: "El acceso para asistentes no está disponible." };
  if (!ID_RE.test(p.authorizationId)) return { ok: false, status: 400, error: "Solicitud no válida." };
  if (claimsSinVerificar(p.userJwt).client_id) return { ok: false, status: 403, error: "Usa tu sesión de la app, no un token de asistente." };
  const r = await authApi(p.cfg, p.anonKey, p.userJwt, `/oauth/authorizations/${encodeURIComponent(p.authorizationId)}`, { method: "GET" }, p.fetchImpl ?? fetch);
  if (r.status !== 200 || !r.body) return { ok: false, status: 404, error: "La solicitud ha caducado o no existe." };
  if (typeof r.body.redirect_url === "string" && !r.body.authorization_id) return { ok: true, redirect_url: r.body.redirect_url };
  const d = r.body as unknown as Detalles;
  if (!d.client?.id || typeof d.redirect_uri !== "string") return { ok: false, status: 502, error: "Respuesta inesperada del servidor de identidad." };
  if (d.user?.id && d.user.id !== p.userId) return { ok: false, status: 403, error: "Esta solicitud es de otra cuenta." };
  return { ok: true, detalles: d };
}

/** ¿Puede ESTE usuario aprobar ESTA solicitud? */
export function evaluar(cfg: McpConfig, d: Detalles, acceso: AccesoMcp | null): { permitido: true } | { permitido: false; motivo: string } {
  const porLista = cfg.allowedClientIds.includes(d.client.id);
  const porRetorno = redirectPermitido(d.redirect_uri, cfg.allowedRedirectHosts);
  if (cfg.allowedClientIds.length > 0 && !porLista) return { permitido: false, motivo: "Aplicación no admitida." };
  if (!porLista && !porRetorno) return { permitido: false, motivo: "Aplicación no admitida." };
  if (!vigente(acceso)) return { permitido: false, motivo: "Tu cuenta no tiene habilitado el acceso para asistentes." };
  return { permitido: true };
}

export async function decidir(p: {
  cfg: McpConfig;
  anonKey: string;
  userJwt: string;
  userId: string;
  authorizationId: string;
  aprobar: boolean;
  /** Service role: lee y vincula mcp_access del propio usuario. */
  admin: SupabaseClient;
  fetchImpl?: Fetch;
}): Promise<{ ok: true; redirect_url: string } | ConsentError> {
  const f = p.fetchImpl ?? fetch;
  const sol = await leerSolicitud(p);
  if (!sol.ok) return sol;
  if ("redirect_url" in sol) return { ok: true, redirect_url: sol.redirect_url };

  if (p.aprobar) {
    const { data, error } = await p.admin.from("mcp_access").select("enabled, expires_at, revoked_at, allowed_client_ids, updated_at").eq("user_id", p.userId).maybeSingle();
    if (error) return { ok: false, status: 502, error: "No se pudo comprobar el acceso." };
    const acceso = (data as AccesoMcp | null) ?? null;
    const ev = evaluar(p.cfg, sol.detalles, acceso);
    if (!ev.permitido) return { ok: false, status: 403, error: ev.motivo };
    const lista = [...new Set([...(acceso!.allowed_client_ids ?? []), sol.detalles.client.id])];
    const up = await p.admin.from("mcp_access").update({ allowed_client_ids: lista, updated_at: new Date().toISOString() }).eq("user_id", p.userId).select("user_id");
    if (up.error) return { ok: false, status: 502, error: "No se pudo registrar la autorización." };
  }

  const r = await authApi(p.cfg, p.anonKey, p.userJwt, `/oauth/authorizations/${encodeURIComponent(p.authorizationId)}/consent`, { method: "POST", body: JSON.stringify({ action: p.aprobar ? "approve" : "deny" }) }, f);
  const url = r.body?.redirect_url;
  if (r.status !== 200 || typeof url !== "string") return { ok: false, status: 502, error: "No se pudo completar la autorización." };
  return { ok: true, redirect_url: url };
}
