import { NextResponse, type NextRequest } from "next/server";
import { requireTrainerForClient } from "@/lib/auth/guards";
import { mcpConfig } from "@/lib/mcp/config";
import { habilitarAcceso, leerAcceso, revocarAcceso, vigente, type AccesoResult } from "@/lib/mcp/access";

/** Acceso MCP de un cliente Antifrágil. Solo entrenadores. */
const reply = (r: AccesoResult, mcpActivo: boolean) =>
  r.ok
    ? NextResponse.json({ mcp_activo: mcpActivo, acceso: r.acceso, vigente: vigente(r.acceso) }, { headers: { "Cache-Control": "no-store" } })
    : NextResponse.json({ mcp_activo: mcpActivo, error: r.error }, { status: r.status });

export async function GET(request: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const auth = await requireTrainerForClient(request, (await ctx.params).userId);
  if (!auth.ok) return auth.response;
  return reply(await leerAcceso(auth.value.db, auth.value.clientId), mcpConfig().enabled);
}

export async function POST(request: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const auth = await requireTrainerForClient(request, (await ctx.params).userId);
  if (!auth.ok) return auth.response;
  let dias: unknown;
  try {
    dias = ((await request.json()) as { dias?: unknown }).dias;
  } catch {
    return NextResponse.json({ error: "JSON no válido" }, { status: 400 });
  }
  if (typeof dias !== "number" || !Number.isInteger(dias) || dias < 1 || dias > 365) {
    return NextResponse.json({ error: "dias debe ser un entero entre 1 y 365" }, { status: 400 });
  }
  const cfg = mcpConfig();
  return reply(await habilitarAcceso(auth.value.db, { userId: auth.value.clientId, dias, clientIds: cfg.allowedClientIds, redirectHosts: cfg.allowedRedirectHosts, mcpActivo: cfg.enabled }), cfg.enabled);
}

export async function DELETE(request: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const auth = await requireTrainerForClient(request, (await ctx.params).userId);
  if (!auth.ok) return auth.response;
  return reply(await revocarAcceso(auth.value.db, auth.value.clientId), mcpConfig().enabled);
}
