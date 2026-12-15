/**
 * Autorización en servidor. Toda ruta /api/admin/* y toda acción que use
 * service_role debe pasar por aquí: el rol se deriva del usuario que
 * GoTrue devuelve para el token (verificado en servidor), nunca de datos
 * que mande el navegador.
 */
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAdmin } from "@/lib/admin";
import { createAnonServerClient, createServiceClient } from "@/lib/supabase/admin";
import { isMcpCredential } from "@/lib/mcp/oauth/util";

export type Role = "trainer" | "client";
export type AuthedUser = { id: string; email: string | null; role: Role };

export type Guard<T> = { ok: true; value: T } | { ok: false; response: NextResponse };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

/** Hoy el rol "entrenador" = lista única de lib/admin.ts (sin cambios de quién lo es). */
export function roleOf(email: string | null | undefined): Role {
  return isAdmin(email) ? "trainer" : "client";
}

export function bearerToken(request: Request): string | null {
  const h = request.headers.get("authorization");
  if (!h || !/^Bearer\s+/i.test(h)) return null;
  const t = h.replace(/^Bearer\s+/i, "").trim();
  return t.length > 0 ? t : null;
}

export function deny(status: 400 | 401 | 403 | 404 | 409, error: string): { ok: false; response: NextResponse } {
  return { ok: false, response: NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } }) };
}

/**
 * ¿Es un JWT emitido a una aplicación OAuth de Supabase? Lleva `client_id`.
 * Hoy el MCP no usa el servidor OAuth de Supabase; se mantiene por si algún
 * día se activa. Se lee DESPUÉS de que GoTrue haya validado el token.
 */
export function esTokenDeAsistente(token: string): boolean {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof payload?.client_id === "string" && payload.client_id !== "";
  } catch {
    return false;
  }
}

/**
 * Valida el access token con GoTrue (firma, caducidad y sesión vigente).
 * Las credenciales de asistentes solo sirven para /api/mcp: aquí se
 * rechazan. Las del MCP (lmat_…) ni siquiera se envían a GoTrue.
 */
export async function requireUser(request: Request): Promise<Guard<AuthedUser>> {
  const token = bearerToken(request);
  if (!token) return deny(401, "No autenticado");
  if (isMcpCredential(token)) return deny(401, "Las credenciales de asistentes solo sirven para el MCP");
  try {
    const { data, error } = await createAnonServerClient().auth.getUser(token);
    if (error || !data?.user) return deny(401, "Sesión no válida o caducada");
    if (esTokenDeAsistente(token)) return deny(403, "Los tokens de asistentes solo sirven para el MCP");
    const email = data.user.email ?? null;
    return { ok: true, value: { id: data.user.id, email, role: roleOf(email) } };
  } catch {
    return deny(401, "Sesión no válida o caducada");
  }
}

export type TrainerCtx = { user: AuthedUser; db: SupabaseClient };

export async function requireTrainer(request: Request): Promise<Guard<TrainerCtx>> {
  const u = await requireUser(request);
  if (!u.ok) return u;
  if (u.value.role !== "trainer") return deny(403, "No autorizado");
  return { ok: true, value: { user: u.value, db: createServiceClient() } };
}

/**
 * El cliente debe existir como cliente de Antifrágil. Responde 404 (no 403)
 * para no revelar si un id corresponde a otro usuario de la app.
 * Nota: el esquema actual no asigna clientes a un entrenador concreto;
 * todos los entrenadores del servicio comparten la cartera Antifrágil.
 */
export async function requireAntifragilClient(db: SupabaseClient, userId: unknown): Promise<Guard<string>> {
  if (!isUuid(userId)) return deny(404, "Cliente no encontrado");
  const { data, error } = await db
    .from("user_profiles")
    .select("user_id, is_antifragil")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) return deny(404, "Cliente no encontrado");
  if (!data || (data as { is_antifragil?: boolean | null }).is_antifragil !== true) {
    return deny(404, "Cliente no encontrado");
  }
  return { ok: true, value: userId };
}

/** Atajo para rutas /api/admin/antifragil/[userId]/*. */
export async function requireTrainerForClient(
  request: Request,
  userId: unknown
): Promise<Guard<TrainerCtx & { clientId: string }>> {
  const t = await requireTrainer(request);
  if (!t.ok) return t;
  const c = await requireAntifragilClient(t.value.db, userId);
  if (!c.ok) return c;
  return { ok: true, value: { ...t.value, clientId: c.value } };
}
