import type { McpConfig } from "../config";
import type { Cliente, OAuthStore } from "./store";
import { asistenteDeRetorno } from "./util";

/**
 * Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document):
 * el client_id es una URL https cuyo documento JSON describe al cliente.
 * Solo se descargan de hosts de la lista (Claude, ChatGPT): sin SSRF hacia
 * direcciones arbitrarias. Sin redirecciones, 5 s y 16 KB como máximo.
 */
const MAX = 16 * 1024;
const REFRESCO_MS = 24 * 3600_000;

export function esClientIdUrl(id: string): boolean {
  return id.startsWith("https://");
}

export function urlCimdValida(id: string, hosts: string[]): URL | null {
  let u: URL;
  try {
    u = new URL(id);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.hash || u.port || u.pathname === "/" || u.href !== id) return null;
  if (/(^|\/)\.\.?(\/|$)/.test(u.pathname)) return null;
  return hosts.includes(u.hostname.toLowerCase()) ? u : null;
}

async function descargar(u: URL, fetchImpl: typeof fetch): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetchImpl(u.href, { redirect: "error", signal: ctrl.signal, headers: { accept: "application/json" }, cache: "no-store" });
    if (r.status !== 200) return null;
    const len = Number(r.headers.get("content-length") ?? "0");
    if (len > MAX) return null;
    const txt = await r.text();
    if (txt.length > MAX) return null;
    return JSON.parse(txt);
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export type ResultadoCimd = { ok: true; cliente: Cliente } | { ok: false; error: string };

export async function resolverCimd(clientId: string, cfg: McpConfig, store: OAuthStore, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<ResultadoCimd> {
  if (!cfg.cimd) return { ok: false, error: "Este servidor no admite client_id por URL." };
  const u = urlCimdValida(clientId, cfg.cimdHosts);
  if (!u) return { ok: false, error: "Aplicación no admitida." };
  const cache = await store.leerCliente(clientId);
  if (cache && cache.tipo === "cimd" && now - new Date(cache.actualizado_en).getTime() < REFRESCO_MS) return { ok: true, cliente: cache };

  const doc = (await descargar(u, fetchImpl)) as Record<string, unknown> | null;
  if (!doc || typeof doc !== "object") return { ok: false, error: "No se pudo verificar la aplicación." };
  if (doc.client_id !== clientId) return { ok: false, error: "La descripción de la aplicación no coincide." };
  const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((x): x is string => typeof x === "string") : [];
  const validas = uris.filter((x) => asistenteDeRetorno(x, cfg) !== null).slice(0, 10);
  if (validas.length === 0) return { ok: false, error: "Aplicación no admitida." };
  const nombre = asistenteDeRetorno(validas[0], cfg)!;
  const guardado = await store.guardarCliente({ client_id: clientId, tipo: "cimd", nombre, redirect_uris: validas });
  if (!guardado || guardado.error) return { ok: false, error: "No se pudo registrar la aplicación." };
  return { ok: true, cliente: guardado };
}
