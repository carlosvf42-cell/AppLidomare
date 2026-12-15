import { handleMcp } from "@/lib/mcp/server";
import { productionDeps } from "@/lib/mcp/runtime";

/**
 * MCP privado de solo lectura. Desactivado (404) salvo MCP_ENABLED=true.
 * Ver docs/mcp.md antes de activarlo.
 */
export const dynamic = "force-dynamic";

const handle = (req: Request) => handleMcp(req, productionDeps());
export const POST = handle;
export const GET = handle;
export const DELETE = handle;
export const OPTIONS = handle;
