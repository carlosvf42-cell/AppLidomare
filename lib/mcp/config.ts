/**
 * Configuración del MCP de Lidomare (solo lectura). DESACTIVADO salvo
 * MCP_ENABLED=true y una lista de piloto no vacía. Sin secretos: solo URLs
 * públicas y los ids de los usuarios del piloto.
 *
 * El servidor de autorización OAuth 2.1 es la propia app (issuer = origen
 * del sitio). No se usa el servidor OAuth de Supabase ni se tocan sus claves.
 */
export type McpConfig = {
  enabled: boolean;
  /** Origen público de la app, sin barra final (p. ej. https://app-lidomare.vercel.app) */
  site: string;
  importUsers?: Set<string>;
  /** Emisor OAuth (= site) */
  issuer: string;
  /** URL del recurso protegido: <site>/api/mcp */
  resource: string;
  /** Documento RFC 9728 del recurso */
  resourceMetadataUrl: string;
  /** Usuarios del piloto. "*" = cualquiera con acceso habilitado. Vacío = nadie. */
  pilot: Set<string> | "*";
  /** Hosts cuyos client_id URL (CIMD) se aceptan y se descargan */
  cimdHosts: string[];
  /** Anunciar y aceptar CIMD (Client ID Metadata Documents) */
  cimd: boolean;
  /** Admitir redirect_uri http://localhost:* (Claude Code, MCP Inspector) */
  loopback: boolean;
  /** redirect_uri exactas adicionales */
  extraRedirectUris: string[];
  /** Orígenes de navegador admitidos en /api/mcp (las llamadas servidor-a-servidor no envían Origin) */
  allowedOrigins: string[];
};

export const SCOPE = "entrenos:leer";
export const IMPORT_SCOPE = "entrenos:importar";
export const SCOPES_SUPPORTED = [SCOPE, "offline_access"];
export const ACCESS_TTL = 3600; // 1 h
export const REFRESH_TTL = 30 * 86_400; // 30 días (rota en cada uso)
export const CODE_TTL = 300; // 5 min

const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

function origin(raw: string | undefined): string {
  if (!raw) return "";
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") return "";
    return u.origin;
  } catch {
    return "";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function mcpConfig(env: Record<string, string | undefined> = process.env): McpConfig {
  const site = origin(env.MCP_PUBLIC_URL || env.NEXT_PUBLIC_SITE_URL);
  const rawPilot = (env.MCP_PILOT_USER_IDS ?? "").trim();
  const pilot: McpConfig["pilot"] = rawPilot === "*" ? "*" : new Set(list(rawPilot).filter((x) => UUID_RE.test(x)).map((x) => x.toLowerCase()));
  const hayPiloto = pilot === "*" || pilot.size > 0;
  return {
    enabled: env.MCP_ENABLED === "true" && !!site && hayPiloto,
    site,
    importUsers: new Set(list(env.MCP_IMPORT_USER_IDS).filter((x) => UUID_RE.test(x)).map((x) => x.toLowerCase())),
    issuer: site,
    resource: `${site}/api/mcp`,
    resourceMetadataUrl: `${site}/.well-known/oauth-protected-resource/api/mcp`,
    pilot,
    cimdHosts: ["claude.ai", "claude.com", "chatgpt.com", ...list(env.MCP_CIMD_HOSTS).map((h) => h.toLowerCase())],
    cimd: env.MCP_CIMD !== "false",
    loopback: env.MCP_PERMITIR_LOCALHOST === "true",
    extraRedirectUris: list(env.MCP_REDIRECT_URIS_EXTRA),
    allowedOrigins: list(env.MCP_ALLOWED_ORIGINS),
  };
}

export function enPiloto(cfg: McpConfig, userId: string): boolean {
  return cfg.enabled && (cfg.pilot === "*" || cfg.pilot.has(userId.toLowerCase()));
}

export function puedeImportar(cfg: McpConfig, userId: string): boolean {
  return enPiloto(cfg, userId) && cfg.importUsers?.has(userId.toLowerCase()) === true;
}

export function scopesSupported(cfg: McpConfig) {
  return cfg.importUsers?.size ? [...SCOPES_SUPPORTED, IMPORT_SCOPE] : SCOPES_SUPPORTED;
}

/** RFC 9728: el recurso y su servidor de autorización (la propia app). */
export function protectedResourceMetadata(cfg: McpConfig) {
  return {
    resource: cfg.resource,
    authorization_servers: [cfg.issuer],
    scopes_supported: scopesSupported(cfg),
    bearer_methods_supported: ["header"],
    resource_name: cfg.importUsers?.size ? "Lido Mare · mis entrenamientos" : "Lido Mare · mis entrenamientos (solo lectura)",
  };
}

/** RFC 8414 (+ CIMD, RFC 9207). */
export function authorizationServerMetadata(cfg: McpConfig) {
  return {
    issuer: cfg.issuer,
    authorization_endpoint: `${cfg.site}/oauth/authorize`,
    token_endpoint: `${cfg.site}/api/oauth/token`,
    registration_endpoint: `${cfg.site}/api/oauth/register`,
    revocation_endpoint: `${cfg.site}/api/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: scopesSupported(cfg),
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: cfg.cimd,
    service_documentation: `${cfg.site}/perfil`,
  };
}
