import { NextResponse, type NextRequest } from "next/server";
import { bearerToken, requireUser } from "@/lib/auth/guards";
import { createServiceClient } from "@/lib/supabase/admin";
import { mcpConfig } from "@/lib/mcp/config";
import { decidir } from "@/lib/mcp/consent";

/**
 * Aprueba o deniega una solicitud OAuth. Aprobar solo es posible si el
 * asistente está admitido y el usuario tiene acceso vigente; en ese caso el
 * client_id queda vinculado a su cuenta (y solo a la suya) en mcp_access.
 */
const H = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  let body: { authorization_id?: unknown; decision?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON no válido" }, { status: 400, headers: H });
  }
  if (typeof body.authorization_id !== "string" || (body.decision !== "aprobar" && body.decision !== "denegar")) {
    return NextResponse.json({ error: "Solicitud no válida" }, { status: 400, headers: H });
  }
  const r = await decidir({
    cfg: mcpConfig(),
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
    userJwt: bearerToken(request)!,
    userId: auth.value.id,
    authorizationId: body.authorization_id,
    aprobar: body.decision === "aprobar",
    admin: createServiceClient(),
  });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status, headers: H });
  return NextResponse.json({ redirect_url: r.redirect_url }, { headers: H });
}
