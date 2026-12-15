import { NextResponse, type NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/guards";
import { mcpConfig } from "@/lib/mcp/config";
import { decidirSolicitud } from "@/lib/mcp/oauth/usuario";
import { store } from "@/lib/mcp/runtime";

/**
 * Aprobar o denegar. Toda la solicitud se vuelve a validar aquí. Exige la
 * sesión de la app en la cabecera Authorization (no cookies): sin CSRF.
 */
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  const cfg = mcpConfig();
  if (!cfg.enabled) return NextResponse.json({ error: "No disponible" }, { status: 404 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON no válido" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Solicitud no válida" }, { status: 400 });
  try {
    const r = await decidirSolicitud(cfg, store(), auth.value.id, body as Record<string, unknown>);
    return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "No se pudo completar la autorización" }, { status: 503 });
  }
}
