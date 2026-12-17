import { ToolInputError } from "./tools";
import { FixedWindowLimiter } from "@/lib/auth/recovery";
import { createServiceClient } from "@/lib/supabase/admin";
import { mcpConfig } from "./config";
import { serviceMcpData } from "./data";
import type { OAuthDeps } from "./oauth/endpoints";
import { oauthStore, supabaseRpc } from "./oauth/store";
import type { McpDeps } from "./server";

/**
 * Dependencias reales. El service role SOLO se usa en el servidor: para el
 * estado OAuth (funciones mcp_*) y para leer los entrenamientos del usuario
 * que el token identifica. El asistente nunca lo ve.
 */
const porUsuario = new FixedWindowLimiter(60, 60_000);
const porIp = new FixedWindowLimiter(30, 60_000);

export const store = () => oauthStore(supabaseRpc(createServiceClient()));

export function productionDeps(): McpDeps {
  const cfg = mcpConfig();
  const db = cfg.enabled ? createServiceClient() : null;
  return {
    cfg,
    identify: (hash) => oauthStore(supabaseRpc(db!)).validar(hash),
    dataFor: (who) => serviceMcpData(db!, who.user_id),
    prepararImportacion: async (hash, payload) => {
      const { data, error } = await db!.rpc("mcp_importacion_preparar", { p_access_hash: hash, p_entreno: payload });
      if (error?.code === "P0001") throw new ToolInputError(error.message);
      if (error) throw error;
      return data;
    },
    rateLimit: (key) => porUsuario.take(key),
  };
}

export function oauthDeps(): OAuthDeps {
  const cfg = mcpConfig();
  return { cfg, store: cfg.enabled ? store() : (null as never), rateLimit: (k) => porIp.take(k) };
}
