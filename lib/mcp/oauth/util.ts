import { createHash, randomBytes } from "node:crypto";
import type { McpConfig } from "../config";

/**
 * Credenciales del MCP: cadenas aleatorias OPACAS (256 bits) con prefijo.
 * No son JWT: Supabase y las rutas de la app no las aceptan. En la base de
 * datos solo se guarda su SHA-256.
 */
export const PREFIX = { access: "lmat_", refresh: "lmrt_", code: "lmac_", client: "lmcl_" } as const;

export const newSecret = (prefix: string) => prefix + randomBytes(32).toString("base64url");
export const sha256hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier, "ascii").digest("base64url");

/** RFC 7636: 43–128 caracteres no reservados. */
export const isVerifier = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9._~-]{43,128}$/.test(v);
export const isChallenge = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);

/** ¿Es una credencial del MCP? (para rechazarla en las rutas de la app sin enviarla a ningún sitio) */
export const isMcpCredential = (t: string) => /^lm(at|rt|ac)_/.test(t);

/**
 * Retornos (redirect_uri) admitidos. Lista cerrada: los de Claude y ChatGPT
 * según su documentación, más los exactos que se añadan por configuración.
 * Devuelve el nombre VERIFICADO del asistente (lo que verá el usuario), que
 * no depende de lo que el cliente diga de sí mismo.
 */
export function asistenteDeRetorno(uri: string, cfg: Pick<McpConfig, "loopback" | "extraRedirectUris">): string | null {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return null;
  }
  if (u.username || u.password || u.hash) return null;
  if (cfg.extraRedirectUris.includes(uri)) return u.host;
  if (u.protocol === "https:" && !u.port && !u.search) {
    if ((u.hostname === "claude.ai" || u.hostname === "claude.com") && u.pathname === "/api/mcp/auth_callback") return "Claude";
    if (u.hostname === "chatgpt.com" && (u.pathname === "/connector_platform_oauth_redirect" || /^\/connector\/oauth\/[A-Za-z0-9_-]{1,100}$/.test(u.pathname))) return "ChatGPT";
  }
  if (cfg.loopback && u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) return "Aplicación local de este ordenador";
  return null;
}

export const oauthError = (status: number, error: string, description?: string, extra: Record<string, string> = {}) =>
  Response.json(
    { error, ...(description ? { error_description: description } : {}) },
    { status, headers: { "cache-control": "no-store", pragma: "no-cache", ...extra } }
  );

/** Cuerpo de una petición OAuth: form-urlencoded (estándar) o JSON. */
export async function readParams(req: Request): Promise<Record<string, string> | null> {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  const raw = await req.text();
  if (raw.length > 16 * 1024) return null;
  if (ct.startsWith("application/json")) {
    try {
      const j = JSON.parse(raw);
      if (!j || typeof j !== "object" || Array.isArray(j)) return null;
      return Object.fromEntries(Object.entries(j).filter(([, v]) => typeof v === "string")) as Record<string, string>;
    } catch {
      return null;
    }
  }
  const sp = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of sp) {
    if (k in out) return null; // parámetros repetidos: RFC 6749 §3.1
    out[k] = v;
  }
  return out;
}

/** client_id de la petición: en el cuerpo o en Basic (se ignora el secreto: clientes públicos). */
export function clientIdOf(req: Request, p: Record<string, string>): string | null {
  if (p.client_id) return p.client_id;
  const h = req.headers.get("authorization") ?? "";
  const m = h.match(/^Basic\s+(.+)$/i);
  if (!m) return null;
  try {
    const dec = Buffer.from(m[1], "base64").toString("utf8");
    const i = dec.indexOf(":");
    return decodeURIComponent(i >= 0 ? dec.slice(0, i) : dec) || null;
  } catch {
    return null;
  }
}
