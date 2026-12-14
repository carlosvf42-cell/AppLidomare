import type { SupabaseClient } from "@supabase/supabase-js";

export type ClienteResumen = {
  id: string;
  email: string;
  full_name: string | null;
  /** Sesión de entrenador abierta (iniciada y sin guardar). */
  sesion_activa: { sesion_id: string; entreno_id: string; desde: string } | null;
  ultima_sesion: string | null;
};

/**
 * Cartera de clientes Antifrágil (solo is_antifragil = true). La lista se
 * construye en servidor: el navegador nunca recibe usuarios ajenos.
 */
export async function listAntifragilClients(db: SupabaseClient): Promise<ClienteResumen[]> {
  const { data: perfiles, error } = await db.from("user_profiles").select("user_id").eq("is_antifragil", true);
  if (error) throw new Error("perfiles");
  const ids = new Set(((perfiles ?? []) as Array<{ user_id: string }>).map((p) => p.user_id));
  if (ids.size === 0) return [];

  const users: Array<{ id: string; email?: string; user_metadata?: Record<string, unknown> }> = [];
  for (let page = 1; page <= 50; page++) {
    const { data, error: uErr } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (uErr) throw new Error("usuarios");
    const batch = data?.users ?? [];
    users.push(...batch.filter((u) => ids.has(u.id)));
    if (batch.length < 1000) break;
  }

  const idList = users.map((u) => u.id);
  const { data: abiertas } = await db
    .from("sesiones")
    .select("id, user_id, entreno_id, created_at")
    .in("user_id", idList)
    .eq("origen", "admin")
    .eq("completada", false)
    .order("created_at", { ascending: false });
  const { data: hechas } = await db
    .from("sesiones")
    .select("user_id, fecha")
    .in("user_id", idList)
    .eq("completada", true)
    .order("fecha", { ascending: false });

  const activa = new Map<string, ClienteResumen["sesion_activa"]>();
  for (const s of (abiertas ?? []) as Array<{ id: string; user_id: string; entreno_id: string; created_at: string }>) {
    if (!activa.has(s.user_id)) activa.set(s.user_id, { sesion_id: s.id, entreno_id: s.entreno_id, desde: s.created_at });
  }
  const ultima = new Map<string, string>();
  for (const s of (hechas ?? []) as Array<{ user_id: string; fecha: string }>) {
    if (!ultima.has(s.user_id)) ultima.set(s.user_id, s.fecha);
  }

  return users
    .map((u) => ({
      id: u.id,
      email: u.email ?? "",
      full_name: ((u.user_metadata?.full_name as string | undefined) ?? "").trim() || null,
      sesion_activa: activa.get(u.id) ?? null,
      ultima_sesion: ultima.get(u.id) ?? null,
    }))
    .sort((a, b) => (a.full_name ?? a.email).localeCompare(b.full_name ?? b.email, "es"));
}
