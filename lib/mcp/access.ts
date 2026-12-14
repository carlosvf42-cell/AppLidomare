import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Gestión del acceso MCP de un cliente (solo entrenadores, vía servidor).
 * Reutilizable para cualquier cliente: una fila por usuario en mcp_access.
 * Habilitar exige MCP activo y caducidad; revocar funciona SIEMPRE.
 */
export type AccesoMcp = {
  enabled: boolean;
  expires_at: string | null;
  revoked_at: string | null;
  allowed_client_ids: string[];
  updated_at: string | null;
};

export type AccesoResult = { ok: true; acceso: AccesoMcp | null } | { ok: false; status: 409 | 500 | 503; error: string };

const COLS = "enabled, expires_at, revoked_at, allowed_client_ids, updated_at";
type DbError = { code?: string; message?: string } | null;
const missing = (e: DbError) => !!e && (e.code === "42P01" || e.code === "PGRST205" || /mcp_access/.test(e.message ?? ""));
const pendiente = { ok: false as const, status: 503 as const, error: "La tabla mcp_access no existe todavía (migración pendiente)." };

export function vigente(a: AccesoMcp | null, now = new Date()): boolean {
  return !!a && a.enabled && !a.revoked_at && (!a.expires_at || new Date(a.expires_at) > now);
}

export async function leerAcceso(db: SupabaseClient, userId: string): Promise<AccesoResult> {
  const { data, error } = await db.from("mcp_access").select(COLS).eq("user_id", userId).maybeSingle();
  if (missing(error)) return pendiente;
  if (error) return { ok: false, status: 500, error: "No se pudo leer el acceso" };
  return { ok: true, acceso: (data as AccesoMcp | null) ?? null };
}

/**
 * Habilita (o renueva) el acceso. Los client_id ya aprobados por el propio
 * usuario se conservan; en modo estático se añaden los del servidor. En modo
 * DCR (hosts de retorno) la lista se rellena al aprobar el consentimiento.
 */
export async function habilitarAcceso(
  db: SupabaseClient,
  p: { userId: string; dias: number; clientIds: string[]; redirectHosts?: string[]; mcpActivo: boolean; now?: Date }
): Promise<AccesoResult> {
  if (!p.mcpActivo) return { ok: false, status: 409, error: "El MCP está desactivado en este servidor." };
  if (p.clientIds.length === 0 && (p.redirectHosts ?? []).length === 0) {
    return { ok: false, status: 409, error: "No hay ningún asistente permitido configurado." };
  }
  const previo = await leerAcceso(db, p.userId);
  if (!previo.ok) return previo;
  const now = p.now ?? new Date();
  const row = {
    user_id: p.userId,
    enabled: true,
    scopes: ["training:read"],
    allowed_client_ids: [...new Set([...(previo.acceso?.allowed_client_ids ?? []), ...p.clientIds])],
    expires_at: new Date(now.getTime() + p.dias * 86_400_000).toISOString(),
    revoked_at: null,
    updated_at: now.toISOString(),
  };
  const { data, error } = await db.from("mcp_access").upsert(row, { onConflict: "user_id" }).select(COLS).single();
  if (missing(error)) return pendiente;
  if (error || !data) return { ok: false, status: 500, error: "No se pudo habilitar el acceso" };
  return { ok: true, acceso: data as AccesoMcp };
}

/**
 * Revoca YA: desactiva y olvida los asistentes vinculados (sus tokens dejan
 * de leer datos en la siguiente petición). Volver a habilitar exige que el
 * cliente apruebe de nuevo cada asistente.
 */
export async function revocarAcceso(db: SupabaseClient, userId: string, now = new Date()): Promise<AccesoResult> {
  const { data, error } = await db
    .from("mcp_access")
    .update({ enabled: false, allowed_client_ids: [], revoked_at: now.toISOString(), updated_at: now.toISOString() })
    .eq("user_id", userId)
    .select(COLS);
  if (missing(error)) return pendiente;
  if (error) return { ok: false, status: 500, error: "No se pudo revocar" };
  return { ok: true, acceso: ((data as AccesoMcp[] | null) ?? [])[0] ?? null };
}
