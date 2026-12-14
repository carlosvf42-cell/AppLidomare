import type { SupabaseClient } from "@supabase/supabase-js";
import type { SerieRow, SesionRow } from "@/lib/stats/training";

/**
 * Acceso a datos del MCP. Solo funciones SQL de lectura que filtran por
 * auth.uid() del token y exigen mcp_access_ok(): sin service role, sin
 * parámetros de usuario.
 */
export type Rango = { desde: string | null; hasta: string | null };

export interface McpData {
  accessOk(): Promise<boolean>;
  sesiones(r: Rango): Promise<SesionRow[]>;
  series(r: Rango): Promise<SerieRow[]>;
}

export class McpDataError extends Error {}

export function supabaseMcpData(db: SupabaseClient): McpData {
  return {
    async accessOk() {
      const { data, error } = await db.rpc("mcp_access_ok");
      if (error) throw new McpDataError("access");
      return data === true;
    },
    async sesiones(r) {
      const { data, error } = await db.rpc("mcp_mis_sesiones", { p_desde: r.desde, p_hasta: r.hasta });
      if (error) throw new McpDataError("sesiones");
      return (data ?? []) as SesionRow[];
    },
    async series(r) {
      const { data, error } = await db.rpc("mcp_mis_series", { p_desde: r.desde, p_hasta: r.hasta });
      if (error) throw new McpDataError("series");
      return (data ?? []) as SerieRow[];
    },
  };
}
