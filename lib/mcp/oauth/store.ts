import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Acceso al estado OAuth del MCP: SOLO funciones public.mcp_* que ejecuta
 * service_role (ver la migración 20261215110000). Cada transición
 * (canjear un código, rotar un refresh token) es atómica en Postgres.
 */
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

export class StoreError extends Error {
  constructor(public readonly code: string | undefined, message: string) {
    super(message);
  }
}

/** La migración aún no está aplicada (función inexistente). */
export const isMissing = (e: unknown) => e instanceof StoreError && (e.code === "PGRST202" || e.code === "42883" || e.code === "3F000");

export function supabaseRpc(db: SupabaseClient): Rpc {
  return async (fn, args) => {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw new StoreError(error.code, `${fn}: ${error.message}`);
    return data;
  };
}

export type Cliente = { client_id: string; tipo: "dcr" | "cimd"; nombre: string; redirect_uris: string[]; actualizado_en: string };
export type Identidad = { user_id: string; client_id: string; conexion_id: string; scope: string; resource: string };
export type AccesoEstado = { existe: boolean; vigente: boolean; habilitado: boolean; expira_en: string | null; revocado_en: string | null; conexiones_activas: number };
export type Conexion = { id: string; client_id: string; nombre: string; tipo: string; creado_en: string; ultimo_uso: string | null };
type Resultado = { ok?: true; error?: string; conexion_id?: string; scope?: string };

export function oauthStore(rpc: Rpc) {
  return {
    guardarCliente: (c: { client_id: string; tipo: "dcr" | "cimd"; nombre: string; redirect_uris: string[] }) =>
      rpc("mcp_cliente_guardar", { p_client_id: c.client_id, p_tipo: c.tipo, p_nombre: c.nombre, p_redirect_uris: c.redirect_uris }) as Promise<(Cliente & { error?: string }) | null>,
    leerCliente: (clientId: string) => rpc("mcp_cliente_leer", { p_client_id: clientId }) as Promise<Cliente | null>,
    crearCodigo: (p: { codeHash: string; userId: string; clientId: string; redirectUri: string; challenge: string; scope: string; resource: string; ttl: number }) =>
      rpc("mcp_codigo_crear", {
        p_code_hash: p.codeHash,
        p_user_id: p.userId,
        p_client_id: p.clientId,
        p_redirect_uri: p.redirectUri,
        p_code_challenge: p.challenge,
        p_scope: p.scope,
        p_resource: p.resource,
        p_ttl_segundos: p.ttl,
      }) as Promise<Resultado>,
    canjearCodigo: (p: { codeHash: string; clientId: string; redirectUri: string; verifier: string; resource: string | null; accessHash: string; refreshHash: string; accessTtl: number; refreshTtl: number }) =>
      rpc("mcp_codigo_canjear", {
        p_code_hash: p.codeHash,
        p_client_id: p.clientId,
        p_redirect_uri: p.redirectUri,
        p_code_verifier: p.verifier,
        p_resource: p.resource,
        p_access_hash: p.accessHash,
        p_refresh_hash: p.refreshHash,
        p_access_ttl: p.accessTtl,
        p_refresh_ttl: p.refreshTtl,
      }) as Promise<Resultado>,
    refrescar: (p: { refreshHash: string; clientId: string; accessHash: string; nuevoRefreshHash: string; accessTtl: number; refreshTtl: number }) =>
      rpc("mcp_token_refrescar", {
        p_refresh_hash: p.refreshHash,
        p_client_id: p.clientId,
        p_access_hash: p.accessHash,
        p_refresh_hash_nuevo: p.nuevoRefreshHash,
        p_access_ttl: p.accessTtl,
        p_refresh_ttl: p.refreshTtl,
      }) as Promise<Resultado>,
    validar: (accessHash: string) => rpc("mcp_token_validar", { p_access_hash: accessHash }) as Promise<Identidad | null>,
    revocarToken: (hash: string, clientId: string | null) => rpc("mcp_token_revocar", { p_hash: hash, p_client_id: clientId }),
    conexiones: (userId: string) => rpc("mcp_conexiones_listar", { p_user_id: userId }) as Promise<Conexion[]>,
    revocarConexion: (userId: string, conexionId: string | null) =>
      rpc("mcp_conexion_revocar", { p_user_id: userId, p_conexion_id: conexionId }) as Promise<{ revocadas: number }>,
    acceso: (userId: string) => rpc("mcp_acceso_estado", { p_user_id: userId }) as Promise<AccesoEstado>,
    habilitar: (userId: string, dias: number, nota: string | null) =>
      rpc("mcp_acceso_habilitar", { p_user_id: userId, p_dias: dias, p_nota: nota }) as Promise<AccesoEstado>,
    revocarAcceso: (userId: string) => rpc("mcp_acceso_revocar", { p_user_id: userId }) as Promise<AccesoEstado>,
    limpiar: () => rpc("mcp_limpiar", {}),
  };
}

export type OAuthStore = ReturnType<typeof oauthStore>;
