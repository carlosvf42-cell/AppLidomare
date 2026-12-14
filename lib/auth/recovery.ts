/**
 * Recuperación de contraseña válida en cualquier dispositivo.
 *
 * El flujo anterior (resetPasswordForEmail con PKCE) solo funcionaba si el
 * enlace se abría en el MISMO navegador que lo pidió: en móvil el correo
 * suele abrirse en otro navegador/webview y el canje del código fallaba,
 * devolviendo al login sin explicación. Aquí se genera un token_hash en
 * servidor y se verifica con verifyOtp, que no depende del navegador.
 *
 * Respuesta siempre genérica (no revela si el email existe) y limitada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { confirmLink, normalizeEmail } from "@/lib/auth/links";
import { recoveryEmail, type Mailer } from "@/lib/auth/emails";

export class FixedWindowLimiter {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs: number, private now: () => number = Date.now) {}
  /** true si se permite. */
  take(key: string): boolean {
    const t = this.now();
    const arr = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (arr.length >= this.max) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(t);
    this.hits.set(key, arr);
    if (this.hits.size > 5000) this.hits.clear();
    return true;
  }
}

// Límite por instancia (best effort en serverless). Supabase aplica además
// sus propios límites en la verificación del token.
export const recoveryByEmail = new FixedWindowLimiter(3, 15 * 60 * 1000);
export const recoveryByIp = new FixedWindowLimiter(10, 15 * 60 * 1000);

export const GENERIC_RECOVERY_MESSAGE =
  "Si el email está registrado, recibirás un enlace para cambiar la contraseña. Revisa también spam.";

export async function requestRecovery(opts: {
  db: SupabaseClient;
  rawEmail: unknown;
  ip: string;
  baseUrl: string;
  mailer: Mailer;
  limiters?: { email: FixedWindowLimiter; ip: FixedWindowLimiter };
}): Promise<{ httpStatus: 200 | 429; message: string; sent: boolean }> {
  const limiters = opts.limiters ?? { email: recoveryByEmail, ip: recoveryByIp };
  if (!limiters.ip.take(opts.ip)) {
    return { httpStatus: 429, message: "Demasiados intentos. Espera unos minutos.", sent: false };
  }
  const email = normalizeEmail(opts.rawEmail);
  if (!email || !limiters.email.take(email)) {
    return { httpStatus: 200, message: GENERIC_RECOVERY_MESSAGE, sent: false };
  }
  const { data, error } = await opts.db.auth.admin.generateLink({
    type: "recovery",
    email,
    options: { redirectTo: `${opts.baseUrl}/auth/confirm` },
  });
  const tokenHash = data?.properties?.hashed_token;
  if (error || !tokenHash) return { httpStatus: 200, message: GENERIC_RECOVERY_MESSAGE, sent: false };
  const res = await opts.mailer.send(recoveryEmail(email, confirmLink(opts.baseUrl, tokenHash, "recovery")));
  return { httpStatus: 200, message: GENERIC_RECOVERY_MESSAGE, sent: res.ok };
}
