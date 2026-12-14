import { NextResponse, type NextRequest } from "next/server";
import { isUuid, requireTrainerForClient } from "@/lib/auth/guards";
import { duplicateEntreno } from "@/lib/antifragil/duplicate";

/**
 * "Duplicar sesión anterior": crea un entreno nuevo con la estructura del
 * entreno de esa sesión. No copia series (el histórico no se duplica); la
 * sesión en vivo precarga las cargas anteriores como sugerencias NO
 * completadas (ver GET /sesiones/[sesionId]).
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ userId: string; sesionId: string }> }) {
  const { userId, sesionId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  if (!isUuid(sesionId)) return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  const db = auth.value.db;
  const { data: ses } = await db.from("sesiones").select("id, user_id, entreno_id, completada").eq("id", sesionId).maybeSingle();
  if (!ses || ses.user_id !== userId || !ses.completada || !ses.entreno_id) {
    return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  }
  const r = await duplicateEntreno(db, { userId, sourceEntrenoId: ses.entreno_id as string, createdBy: auth.value.user.id });
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ entreno_id: r.id, prefill_sesion_id: sesionId });
}
