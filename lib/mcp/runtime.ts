import { FixedWindowLimiter } from "@/lib/auth/recovery";
import { createAnonServerClient, createUserClient } from "@/lib/supabase/admin";
import { mcpConfig } from "./config";
import { supabaseMcpData } from "./data";
import type { McpDeps } from "./server";
import { remoteJwks, verifyAccessToken } from "./token";

// 60 peticiones/minuto por usuario y por instancia (best effort).
const limiter = new FixedWindowLimiter(60, 60_000);

/** Dependencias reales: JWKS de Supabase, getUser y RPC con el token del usuario (RLS). */
export function productionDeps(): McpDeps {
  const cfg = mcpConfig();
  return {
    cfg,
    verify: (token) => verifyAccessToken(token, cfg, remoteJwks(cfg.supabaseUrl)),
    confirmSession: async (token) => {
      const { data, error } = await createAnonServerClient().auth.getUser(token);
      return !error && !!data.user;
    },
    dataFor: (token) => supabaseMcpData(createUserClient(token)),
    rateLimit: (key) => limiter.take(key),
  };
}
