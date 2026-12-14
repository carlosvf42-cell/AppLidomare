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

export async function habilitarAcceso(
  db: SupabaseClient,
  p: { userId: string; dias: number; clientIds: string[]; mcpActivo: boolean; now?: Date }
): Promise<AccesoResult> {
  if (!p.mcpActivo) return { ok: false, status: 409, error: "El MCP está desactivado en este servidor." };
  if (p.clientIds.length === 0) return { ok: false, status: 409, error: "No hay ningún cliente OAuth permitido configurado." };
  const now = p.now ?? new Date();
  const row = {
    user_id: p.userId,
    enabled: true,
    scopes: ["training:read"],
    allowed_client_ids: p.clientIds,
    expires_at: new Date(now.getTime() + p.dias * 86_400_000).toISOString(),
    revoked_at: null,
    updated_at: now.toISOString(),
  };
  const { data, error } = await db.from("mcp_access").upsert(row, { onConflict: "user_id" }).select(COLS).single();
  if (missing(error)) return pendiente;
  if (error || !data) return { ok: false, status: 500, error: "No se pudo habilitar el acceso" };
  return { ok: true, acceso: data as AccesoMcp };
}

export async function revocarAcceso(db: SupabaseClient, userId: string, now = new Date()): Promise<AccesoResult> {
  const { data, error } = await db
    .from("mcp_access")
    .update({ enabled: false, revoked_at: now.toISOString(), updated_at: now.toISOString() })
    .eq("user_id", userId)
    .select(COLS);
  if (missing(error)) return pendiente;
  if (error) return { ok: false, status: 500, error: "No se pudo revocar" };
  return { ok: true, acceso: ((data as AccesoMcp[] | null) ?? [])[0] ?? null };
}
