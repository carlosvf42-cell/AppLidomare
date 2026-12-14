import { NextResponse, type NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/guards";
import { mcpConfig } from "@/lib/mcp/config";

/** ¿Está activo el MCP? Para mostrar u ocultar "Asistentes conectados". */
export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  return NextResponse.json({ enabled: mcpConfig().enabled }, { headers: { "Cache-Control": "no-store" } });
}
