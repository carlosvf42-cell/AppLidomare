import { enPiloto, IMPORT_SCOPE, puedeImportar, type McpConfig } from "../config";
import { denegar, emitirCodigo, paramsDe, validarSolicitud } from "./authorize";
import type { OAuthStore } from "./store";

/**
 * Lo que hace el USUARIO con su sesión normal de la app: ver y decidir una
 * solicitud de un asistente, y gestionar sus conexiones. Siempre sobre su
 * propio id (verificado por requireUser), nunca uno recibido del navegador.
 */
export type R = { status: number; body: Record<string, unknown> };

const NO_DISPONIBLE = "El acceso para asistentes no está disponible para tu cuenta. Si crees que es un error, habla con tu entrenador.";

async function elegible(cfg: McpConfig, store: OAuthStore, userId: string): Promise<string | null> {
  if (!enPiloto(cfg, userId)) return NO_DISPONIBLE;
  const a = await store.acceso(userId);
  if (!a.vigente) return a.existe && a.revocado_en ? "Tu acceso para asistentes se ha desactivado. Habla con tu entrenador si quieres recuperarlo." : NO_DISPONIBLE;
  return null;
}

export async function verSolicitud(cfg: McpConfig, store: OAuthStore, userId: string, q: URLSearchParams, fetchImpl?: typeof fetch): Promise<R> {
  if (!cfg.enabled) return { status: 404, body: { error: "No disponible" } };
  const v = await validarSolicitud(paramsDe(q), cfg, store, fetchImpl);
  if (!v.ok) return "redirect_url" in v ? { status: 200, body: { estado: "redirigir", redirect_url: v.redirect_url } } : { status: 400, body: { error: v.error } };
  const importa = v.s.scope.split(" ").includes(IMPORT_SCOPE);
  const motivo = (importa && !puedeImportar(cfg, userId)) ? NO_DISPONIBLE : await elegible(cfg, store, userId);
  if (motivo) return { status: 200, body: { estado: "no-permitido", asistente: v.s.asistente, motivo, redirect_url: denegar(v.s, cfg) } };
  return { status: 200, body: { estado: "pedir", asistente: v.s.asistente, retorno: new URL(v.s.redirectUri).host, ...(importa ? { importa: true } : {}), ...(!q.has("scope") && puedeImportar(cfg,userId) ? { opcion_importar: true } : {}) } };
}

export async function decidirSolicitud(cfg: McpConfig, store: OAuthStore, userId: string, body: Record<string, unknown>, fetchImpl?: typeof fetch): Promise<R> {
  if (!cfg.enabled) return { status: 404, body: { error: "No disponible" } };
  if (body.decision !== "aprobar" && body.decision !== "denegar") return { status: 400, body: { error: "Solicitud no válida" } };
  const v = await validarSolicitud(paramsDe(body), cfg, store, fetchImpl);
  if (!v.ok) return "redirect_url" in v ? { status: 200, body: { redirect_url: v.redirect_url } } : { status: 400, body: { error: v.error } };
  if (body.decision === "denegar") return { status: 200, body: { redirect_url: denegar(v.s, cfg) } };
  const importa = v.s.scope.split(" ").includes(IMPORT_SCOPE);
  const motivo = (importa && !puedeImportar(cfg, userId)) ? NO_DISPONIBLE : await elegible(cfg, store, userId);
  if (motivo) return { status: 403, body: { error: motivo } };
  if (body.incluir_importacion === true && (Object.prototype.hasOwnProperty.call(body, "scope") || !puedeImportar(cfg,userId))) return { status: 403, body: { error: "No se puede ampliar el permiso de esta solicitud." } };
  const permiso = body.incluir_importacion === true ? { ...v.s, scope: `${v.s.scope} ${IMPORT_SCOPE}` } : v.s;
  const r = await emitirCodigo(permiso, userId, cfg, store);
  return r.ok ? { status: 200, body: { redirect_url: r.redirect_url } } : { status: 403, body: { error: r.error } };
}

/** Perfil → «Conectar con IA». 404 para quien no está en el piloto: la sección no existe para él. */
export async function misConexiones(cfg: McpConfig, store: OAuthStore, userId: string): Promise<R> {
  if (!enPiloto(cfg, userId)) return { status: 404, body: { error: "No disponible" } };
  const [acceso, conexiones] = await Promise.all([store.acceso(userId), store.conexiones(userId)]);
  if (!acceso.existe) return { status: 404, body: { error: "No disponible" } };
  return {
    status: 200,
    body: {
      url_mcp: cfg.resource,
      acceso: { vigente: acceso.vigente, expira_en: acceso.expira_en, revocado_en: acceso.revocado_en },
      conexiones: conexiones.map((c) => ({ id: c.id, asistente: c.nombre, desde: c.creado_en, ultimo_uso: c.ultimo_uso })),
    },
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Desconectar una conexión propia (id) o todas (sin id). Funciona siempre, también fuera del piloto. */
export async function desconectar(cfg: McpConfig, store: OAuthStore, userId: string, id: string | null): Promise<R> {
  if (!cfg.enabled) return { status: 404, body: { error: "No disponible" } };
  if (id !== null && !UUID_RE.test(id)) return { status: 400, body: { error: "id no válido" } };
  const r = await store.revocarConexion(userId, id);
  return { status: 200, body: r };
}
