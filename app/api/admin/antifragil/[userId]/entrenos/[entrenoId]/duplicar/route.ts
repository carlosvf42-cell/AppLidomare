import { NextResponse, type NextRequest } from "next/server";
import { isUuid, requireTrainerForClient } from "@/lib/auth/guards";
import { duplicateEntreno } from "@/lib/antifragil/duplicate";

export async function POST(request: NextRequest, ctx: { params: Promise<{ userId: string; entrenoId: string }> }) {
  const { userId, entrenoId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  if (!isUuid(entrenoId)) return NextResponse.json({ error: "Entreno no encontrado" }, { status: 404 });
  const r = await duplicateEntreno(auth.value.db, { userId, sourceEntrenoId: entrenoId, createdBy: auth.value.user.id });
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ id: r.id });
}
