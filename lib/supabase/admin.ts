import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Cliente con service_role. SOLO para código de servidor (route handlers)
 * y siempre DESPUÉS de una comprobación de rol en servidor
 * (`requireTrainer`). Nunca para lecturas que hace el propio cliente.
 */
export function createServiceClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase service client no configurado");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

/** Cliente anónimo (sin sesión) para validar tokens contra GoTrue. */
export function createAnonServerClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Cliente que actúa COMO el usuario del token: PostgREST aplica RLS con su
 * auth.uid(). Para lecturas del propio cliente (Progreso).
 */
export function createUserClient(accessToken: string): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}
