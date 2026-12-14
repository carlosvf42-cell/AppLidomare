/** Utilidades puras de enlaces de autenticación (sin dependencias de red). */

export const OTP_TYPES = ["invite", "recovery", "magiclink", "signup", "email", "email_change"] as const;
export type OtpType = (typeof OTP_TYPES)[number];

export function isOtpType(v: unknown): v is OtpType {
  return typeof v === "string" && (OTP_TYPES as readonly string[]).includes(v);
}

const PROD_FALLBACK = "https://app-lidomare.vercel.app";

/**
 * URL pública de la app para enlaces de correo. Sale SIEMPRE de config
 * (no de la cabecera Host, que un atacante controla).
 */
export function siteUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = (env.NEXT_PUBLIC_SITE_URL ?? PROD_FALLBACK).trim().replace(/\/+$/, "");
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") return PROD_FALLBACK;
    return u.origin;
  } catch {
    return PROD_FALLBACK;
  }
}

/**
 * Enlace propio de confirmación. Lleva el token_hash a una página que
 * pide un toque explícito antes de verificar, para que los escáneres de
 * enlaces del correo (que hacen GET) no consuman el token de un solo uso.
 */
export function confirmLink(base: string, tokenHash: string, type: OtpType): string {
  const u = new URL("/auth/confirm", base);
  u.searchParams.set("token_hash", tokenHash);
  u.searchParams.set("type", type);
  return u.toString();
}

/** Solo rutas internas relativas ("/x"), nunca "//evil" ni URLs absolutas. */
export function safeNextPath(next: string | null | undefined, fallback = "/"): string {
  if (!next || typeof next !== "string") return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  if (/[\r\n]/.test(next)) return fallback;
  if (next.startsWith("/login")) return fallback;
  return next;
}

export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  if (e.length < 3 || e.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return null;
  return e;
}

/** Destino tras verificar un enlace según su tipo. */
export function destinationForOtp(type: OtpType): string {
  if (type === "invite") return "/auth/set-password";
  if (type === "recovery") return "/auth/update-password";
  return "/";
}

export type ConfirmPlan =
  | { kind: "otp"; tokenHash: string; type: OtpType }
  | { kind: "implicit"; accessToken: string; refreshToken: string; type: OtpType | null }
  | { kind: "pkce"; code: string; type: OtpType | null }
  | { kind: "error"; reason: "expired" | "invalid" | "device"; type: OtpType | null }
  | { kind: "none" };

/**
 * Decide qué hacer en /auth/confirm a partir de la URL completa (query y
 * fragmento). Cubre enlaces nuevos (token_hash), enlaces antiguos de
 * Supabase con #access_token (flujo implícito) y PKCE (?code=).
 */
export function planConfirm(href: string): ConfirmPlan {
  const u = new URL(href);
  const q = u.searchParams;
  const h = new URLSearchParams(u.hash.startsWith("#") ? u.hash.slice(1) : u.hash);
  const typeRaw = q.get("type") ?? h.get("type");
  const type = isOtpType(typeRaw) ? typeRaw : null;

  const errCode = h.get("error_code") ?? q.get("error_code") ?? h.get("error") ?? q.get("error");
  if (errCode) {
    if (errCode === "pkce") return { kind: "error", reason: "device", type };
    const expired = /expired|otp_expired|access_denied/i.test(errCode);
    return { kind: "error", reason: expired ? "expired" : "invalid", type };
  }
  const tokenHash = q.get("token_hash");
  if (tokenHash) {
    if (!type || !/^[A-Za-z0-9_-]{8,256}$/.test(tokenHash)) return { kind: "error", reason: "invalid", type };
    return { kind: "otp", tokenHash, type };
  }
  const at = h.get("access_token");
  const rt = h.get("refresh_token");
  if (at && rt) return { kind: "implicit", accessToken: at, refreshToken: rt, type };
  const code = q.get("code");
  if (code) return { kind: "pkce", code, type };
  return { kind: "none" };
}
