import { NextResponse, type NextRequest } from "next/server";
import { bearerToken, requireUser } from "@/lib/auth/guards";
import { createServiceClient } from "@/lib/supabase/admin";
import { mcpConfig } from "@/lib/mcp/config";
import { leerAcceso } from "@/lib/mcp/access";
import { evaluar, leerSolicitud } from "@/lib/mcp/consent";

/**
 * Pantalla de consentimiento: describe la solicitud ?authorization_id= y dice
 * si ESTE usuario puede aprobarla. La decisión real se repite en el servidor
 * al aprobar (/api/oauth/autorizar); esto solo sirve para pintar la pantalla.
 */
const H = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  const cfg = mcpConfig();
  const sol = await leerSolicitud({
    cfg,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
    userJwt: bearerToken(request)!,
    userId: auth.value.id,
    authorizationId: new URL(request.url).searchParams.get("authorization_id") ?? "",
  });
  if (!sol.ok) return NextResponse.json({ error: sol.error }, { status: sol.status, headers: H });
  if ("redirect_url" in sol) return NextResponse.json({ estado: "redirigir", redirect_url: sol.redirect_url }, { headers: H });
  const acc = await leerAcceso(createServiceClient(), auth.value.id);
  const ev = evaluar(cfg, sol.detalles, acc.ok ? acc.acceso : null);
  const d = sol.detalles;
  if (!ev.permitido) return NextResponse.json({ estado: "no-permitido", cliente: d.client.name ?? null, motivo: ev.motivo }, { headers: H });
  return NextResponse.json({ estado: "pedir", cliente: d.client.name ?? d.client.id, redirect_uri: d.redirect_uri, scope: d.scope }, { headers: H });
}
