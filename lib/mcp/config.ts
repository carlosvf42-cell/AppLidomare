/**
 * Configuración del MCP privado. DESACTIVADO salvo MCP_ENABLED=true.
 * Sin secretos: solo URLs públicas e identificadores de cliente OAuth.
 */
export type McpConfig = {
  enabled: boolean;
  /** https://<ref>.supabase.co (sin barra final) */
  supabaseUrl: string;
  /** Emisor esperado de los tokens: <supabaseUrl>/auth/v1 */
  issuer: string;
  /** URL pública del recurso protegido: <site>/api/mcp */
  resource: string;
  /** Documento RFC 9728 del recurso */
  resourceMetadataUrl: string;
  /**
   * Modo estático: client_id OAuth registrados a mano (si hay alguno, el
   * token DEBE ser de uno de ellos).
   */
  allowedClientIds: string[];
  /**
   * Hosts de retorno (redirect_uri) de asistentes admitidos, p. ej.
   * chatgpt.com, claude.ai. Necesario con registro dinámico (DCR): el
   * consentimiento solo se aprueba si el retorno va a uno de ellos.
   */
  allowedRedirectHosts: string[];
  /** Orígenes de navegador admitidos (las llamadas servidor-a-servidor no envían Origin) */
  allowedOrigins: string[];
};

const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

const stripSlash = (u: string) => u.replace(/\/+$/, "");

export function mcpConfig(env: Record<string, string | undefined> = process.env): McpConfig {
  const supabaseUrl = stripSlash(env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  const site = stripSlash(env.MCP_PUBLIC_URL || env.NEXT_PUBLIC_SITE_URL || "");
  const resource = `${site}/api/mcp`;
  return {
    enabled:
      env.MCP_ENABLED === "true" && !!supabaseUrl && !!site && (list(env.MCP_ALLOWED_CLIENT_IDS).length > 0 || list(env.MCP_ALLOWED_REDIRECT_HOSTS).length > 0),
    supabaseUrl,
    issuer: `${supabaseUrl}/auth/v1`,
    resource,
    resourceMetadataUrl: `${site}/.well-known/oauth-protected-resource/api/mcp`,
    allowedClientIds: list(env.MCP_ALLOWED_CLIENT_IDS),
    allowedRedirectHosts: list(env.MCP_ALLOWED_REDIRECT_HOSTS).map((h) => h.toLowerCase()),
    allowedOrigins: list(env.MCP_ALLOWED_ORIGINS),
  };
}

/** Documento RFC 9728 (OAuth Protected Resource Metadata). */
export function protectedResourceMetadata(cfg: McpConfig) {
  return {
    resource: cfg.resource,
    authorization_servers: [cfg.issuer],
    bearer_methods_supported: ["header"],
    resource_name: "Lido Mare · entrenamientos (solo lectura)",
  };
}
