/**
 * Alta de cliente por invitación, idempotente:
 * - El ID del cliente sale SIEMPRE de Supabase Auth (generateLink o búsqueda
 *   por email en servidor). Nunca se acepta un ID del navegador.
 * - El perfil Antifrágil se provisiona con upsert sobre user_id: repetir la
 *   invitación (enlace caducado, correo perdido, doble clic) no duplica nada.
 * - Usuario ya registrado: no se le reinvita; se le provisiona y se indica que
 *   entre con su contraseña o la recupere.
 * - El perfil se provisiona ANTES de enviar el correo: si el envío falla, el
 *   reintento es seguro.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { roleOf } from "@/lib/auth/guards";
import { confirmLink, normalizeEmail } from "@/lib/auth/links";
import { inviteEmail, type Mailer } from "@/lib/auth/emails";

export type InviteStatus = "invited" | "existing";

export type InviteResult =
  | { ok: true; id: string; status: InviteStatus; emailSent: boolean; antifragil: boolean }
  | { ok: false; httpStatus: 400 | 409 | 500 | 502; error: string; id?: string };

type GenerateLinkError = { message?: string; code?: string; status?: number } | null;

function isEmailExists(err: GenerateLinkError): boolean {
  if (!err) return false;
  if (err.code === "email_exists" || err.code === "user_already_exists") return true;
  return /already (been )?registered|already exists/i.test(err.message ?? "");
}

/** Búsqueda por email en servidor (Auth admin no expone getUserByEmail). */
export async function findUserIdByEmail(db: SupabaseClient, email: string): Promise<string | null> {
  const perPage = 1000;
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error("No se pudo consultar usuarios");
    const users = data?.users ?? [];
    const hit = users.find((u) => (u.email ?? "").toLowerCase() === email);
    if (hit) return hit.id;
    if (users.length < perPage) return null;
  }
  return null;
}

export async function provisionAntifragil(db: SupabaseClient, userId: string): Promise<boolean> {
  const { error } = await db
    .from("user_profiles")
    .upsert({ user_id: userId, is_antifragil: true, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  return !error;
}

export async function inviteClient(opts: {
  db: SupabaseClient;
  rawEmail: unknown;
  antifragil: boolean;
  baseUrl: string;
  mailer: Mailer;
}): Promise<InviteResult> {
  const email = normalizeEmail(opts.rawEmail);
  if (!email) return { ok: false, httpStatus: 400, error: "Email no válido." };
  if (roleOf(email) === "trainer") {
    return { ok: false, httpStatus: 409, error: "Ese email es de un entrenador; no se da de alta como cliente." };
  }

  const { data, error } = await opts.db.auth.admin.generateLink({
    type: "invite",
    email,
    options: { redirectTo: `${opts.baseUrl}/auth/confirm` },
  });

  let userId: string | null = null;
  let status: InviteStatus = "invited";
  let tokenHash: string | null = null;

  if (error) {
    if (!isEmailExists(error as GenerateLinkError)) {
      return { ok: false, httpStatus: 500, error: "No se pudo generar la invitación." };
    }
    userId = await findUserIdByEmail(opts.db, email);
    if (!userId) return { ok: false, httpStatus: 500, error: "El usuario existe pero no se pudo localizar." };
    status = "existing";
  } else {
    userId = data?.user?.id ?? null;
    tokenHash = data?.properties?.hashed_token ?? null;
    if (!userId || !tokenHash) return { ok: false, httpStatus: 500, error: "Respuesta de invitación incompleta." };
  }

  if (opts.antifragil) {
    const ok = await provisionAntifragil(opts.db, userId);
    if (!ok) return { ok: false, httpStatus: 500, error: "No se pudo dar de alta como cliente Antifrágil.", id: userId };
  }

  if (status === "existing") {
    return { ok: true, id: userId, status, emailSent: false, antifragil: opts.antifragil };
  }

  const sent = await opts.mailer.send(inviteEmail(email, confirmLink(opts.baseUrl, tokenHash!, "invite")));
  if (!sent.ok) {
    return {
      ok: false,
      httpStatus: 502,
      error: "El cliente quedó dado de alta, pero no se pudo enviar el email. Reintenta la invitación.",
      id: userId,
    };
  }
  return { ok: true, id: userId, status, emailSent: true, antifragil: opts.antifragil };
}
