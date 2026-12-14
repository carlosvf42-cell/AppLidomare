import { NextResponse, type NextRequest } from "next/server";
import { bearerToken, requireUser } from "@/lib/auth/guards";
import { createUserClient } from "@/lib/supabase/admin";
import { mcpConfig } from "@/lib/mcp/config";

/**
 * Para la pantalla de consentimiento: ¿puede ESTE usuario (token de sesión)
 * autorizar a ESTE cliente OAuth? Solo si el MCP está activo, el client_id
 * está en la lista del servidor y el usuario tiene acceso habilitado en BD.
 */
export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  const cfg = mcpConfig();
  const clientId = new URL(request.url).searchParams.get("client_id") ?? "";
  const headers = { "Cache-Control": "no-store" };
  if (!cfg.enabled || !clientId || clientId.length > 200 || !cfg.allowedClientIds.includes(clientId)) {
    return NextResponse.json({ enabled: cfg.enabled, allowed: false }, { headers });
  }
  const { data, error } = await createUserClient(bearerToken(request)!).rpc("mcp_access_allowed", { p_client_id: clientId });
  if (error) return NextResponse.json({ enabled: true, allowed: false, error: "No se pudo comprobar el acceso" }, { status: 500, headers });
  return NextResponse.json({ enabled: true, allowed: data === true }, { headers });
}
