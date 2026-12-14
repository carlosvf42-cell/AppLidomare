import { mcpConfig, protectedResourceMetadata } from "./config";

/** RFC 9728. 404 mientras el MCP esté desactivado. */
export function protectedResourceResponse(): Response {
  const cfg = mcpConfig();
  if (!cfg.enabled) return Response.json({ error: "not_found" }, { status: 404 });
  return Response.json(protectedResourceMetadata(cfg), {
    headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" },
  });
}
