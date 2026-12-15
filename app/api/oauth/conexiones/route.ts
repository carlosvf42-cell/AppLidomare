import { NextResponse, type NextRequest } from "next/server";
import { requireUser } from "@/lib/auth/guards";
import { mcpConfig } from "@/lib/mcp/config";
import { desconectar, misConexiones } from "@/lib/mcp/oauth/usuario";
import { store } from "@/lib/mcp/runtime";

/** Perfil → «Conectar con IA»: mis conexiones (GET) y desconectar (DELETE ?id= o todas). */
export const dynamic = "force-dynamic";
const H = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  const cfg = mcpConfig();
  if (!cfg.enabled) return NextResponse.json({ error: "No disponible" }, { status: 404, headers: H });
  try {
    const r = await misConexiones(cfg, store(), auth.value.id);
    return NextResponse.json(r.body, { status: r.status, headers: H });
  } catch {
    return NextResponse.json({ error: "No disponible" }, { status: 404, headers: H });
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  const cfg = mcpConfig();
  if (!cfg.enabled) return NextResponse.json({ error: "No disponible" }, { status: 404, headers: H });
  try {
    const r = await desconectar(cfg, store(), auth.value.id, new URL(request.url).searchParams.get("id"));
    return NextResponse.json(r.body, { status: r.status, headers: H });
  } catch {
    return NextResponse.json({ error: "No se pudo desconectar. Inténtalo de nuevo." }, { status: 503, headers: H });
  }
}
