import { NextResponse, type NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/guards";
import { mcpConfig } from "@/lib/mcp/config";
import { verSolicitud } from "@/lib/mcp/oauth/usuario";
import { store } from "@/lib/mcp/runtime";

/** Pantalla de autorización: describe la solicitud y si ESTE usuario puede aprobarla. */
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  const cfg = mcpConfig();
  if (!cfg.enabled) return NextResponse.json({ error: "No disponible" }, { status: 404 });
  try {
    const r = await verSolicitud(cfg, store(), auth.value.id, new URL(request.url).searchParams);
    return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "No se pudo cargar la solicitud" }, { status: 503 });
  }
}
