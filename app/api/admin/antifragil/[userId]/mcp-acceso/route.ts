import { NextResponse, type NextRequest } from "next/server";
import { requireTrainerForClient } from "@/lib/auth/guards";
import { enPiloto, mcpConfig } from "@/lib/mcp/config";
import { isMissing, oauthStore, supabaseRpc, type AccesoEstado } from "@/lib/mcp/oauth/store";

/**
 * Acceso de un cliente a su asistente de IA (MCP, solo lectura). Solo
 * entrenadores. Habilitar exige MCP activo y que el cliente esté en la
 * lista del piloto (MCP_PILOT_USER_IDS). Revocar funciona SIEMPRE.
 */
export const dynamic = "force-dynamic";
const H = { "Cache-Control": "no-store" };
type Ctx = { params: Promise<{ userId: string }> };

const reply = (clientId: string, acceso: AccesoEstado | null) => {
  const cfg = mcpConfig();
  return NextResponse.json({ mcp_activo: cfg.enabled, en_piloto: enPiloto(cfg, clientId), acceso, vigente: !!acceso?.vigente }, { headers: H });
};
const fallo = (e: unknown) =>
  isMissing(e)
    ? NextResponse.json({ error: "La migración del MCP aún no está aplicada." }, { status: 503, headers: H })
    : NextResponse.json({ error: "No se pudo completar" }, { status: 500, headers: H });

export async function GET(request: NextRequest, ctx: Ctx) {
  const auth = await requireTrainerForClient(request, (await ctx.params).userId);
  if (!auth.ok) return auth.response;
  try {
    return reply(auth.value.clientId, await oauthStore(supabaseRpc(auth.value.db)).acceso(auth.value.clientId));
  } catch (e) {
    return fallo(e);
  }
}

export async function POST(request: NextRequest, ctx: Ctx) {
  const auth = await requireTrainerForClient(request, (await ctx.params).userId);
  if (!auth.ok) return auth.response;
  let dias: unknown;
  try {
    dias = ((await request.json()) as { dias?: unknown }).dias;
  } catch {
    return NextResponse.json({ error: "JSON no válido" }, { status: 400, headers: H });
  }
  if (typeof dias !== "number" || !Number.isInteger(dias) || dias < 1 || dias > 365) {
    return NextResponse.json({ error: "dias debe ser un entero entre 1 y 365" }, { status: 400, headers: H });
  }
  const cfg = mcpConfig();
  if (!cfg.enabled) return NextResponse.json({ error: "El MCP está desactivado en este servidor." }, { status: 409, headers: H });
  if (!enPiloto(cfg, auth.value.clientId)) return NextResponse.json({ error: "Este cliente no está en el piloto." }, { status: 409, headers: H });
  try {
    return reply(auth.value.clientId, await oauthStore(supabaseRpc(auth.value.db)).habilitar(auth.value.clientId, dias, null));
  } catch (e) {
    return fallo(e);
  }
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const auth = await requireTrainerForClient(request, (await ctx.params).userId);
  if (!auth.ok) return auth.response;
  try {
    return reply(auth.value.clientId, await oauthStore(supabaseRpc(auth.value.db)).revocarAcceso(auth.value.clientId));
  } catch (e) {
    return fallo(e);
  }
}
