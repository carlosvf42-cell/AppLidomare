import { handleRegister, preflight } from "@/lib/mcp/oauth/endpoints";
import { oauthDeps } from "@/lib/mcp/runtime";

/** OAuth 2.1 del MCP (ver docs/mcp.md). 404 mientras el MCP esté desactivado. */
export const dynamic = "force-dynamic";
export const POST = (req: Request) => handleRegister(req, oauthDeps());
export const OPTIONS = () => preflight();
