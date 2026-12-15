import { authorizationServerMetadata, mcpConfig, protectedResourceMetadata } from "./config";

/** Metadatos públicos (RFC 9728 y RFC 8414). 404 mientras el MCP esté desactivado. */
const H = { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" };

export function protectedResourceResponse(): Response {
  const cfg = mcpConfig();
  if (!cfg.enabled) return Response.json({ error: "not_found" }, { status: 404 });
  return Response.json(protectedResourceMetadata(cfg), { headers: H });
}

export function authorizationServerResponse(): Response {
  const cfg = mcpConfig();
  if (!cfg.enabled) return Response.json({ error: "not_found" }, { status: 404 });
  return Response.json(authorizationServerMetadata(cfg), { headers: H });
}
