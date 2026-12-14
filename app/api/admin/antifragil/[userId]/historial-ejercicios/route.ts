import { NextResponse, type NextRequest } from "next/server";
import { isUuid, requireTrainerForClient } from "@/lib/auth/guards";
import { loadTraining } from "@/lib/stats/load";
import { exerciseHistory } from "@/lib/stats/training";

/**
 * Para la sesión en vivo: por ejercicio de catálogo, las series reales de la
 * última sesión completada (excluyendo la actual) y el PR histórico.
 * ?ids=<uuid,uuid>&excluir=<sesionId>
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const { userId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  const sp = new URL(request.url).searchParams;
  const ids = (sp.get("ids") ?? "").split(",").filter(Boolean);
  if (ids.length === 0 || ids.length > 100 || !ids.every(isUuid)) {
    return NextResponse.json({ error: "ids no válidos" }, { status: 400 });
  }
  const excluir = sp.get("excluir");
  try {
    const { series } = await loadTraining(auth.value.db, userId);
    return NextResponse.json({ historial: exerciseHistory(series, ids, isUuid(excluir) ? excluir : null) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "No se pudo cargar el histórico" }, { status: 500 });
  }
}
