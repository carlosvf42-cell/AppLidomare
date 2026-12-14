import { NextResponse, type NextRequest } from "next/server";
import { requireTrainerForClient } from "@/lib/auth/guards";
import { loadTraining, parseRange, todayLocal } from "@/lib/stats/load";
import { loadEvolution, summarize } from "@/lib/stats/training";

/** Estadísticas de un cliente Antifrágil (entrenador). ?desde&hasta&ejercicio */
export async function GET(request: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const { userId } = await ctx.params;
  const auth = await requireTrainerForClient(request, userId);
  if (!auth.ok) return auth.response;
  const sp = new URL(request.url).searchParams;
  const range = parseRange(sp);
  if (!range) return NextResponse.json({ error: "Rango de fechas no válido" }, { status: 400 });
  try {
    const db = auth.value.db;
    const [{ sesiones, series }, perfil] = await Promise.all([
      loadTraining(db, userId, range),
      db.from("user_profiles").select("peso_kg").eq("user_id", userId).maybeSingle(),
    ]);
    const resumen = summarize(sesiones, series, { hoy: todayLocal(), pesoCorporal: (perfil.data as { peso_kg?: number | null } | null)?.peso_kg ?? null, ...range });
    const ejercicio = sp.get("ejercicio");
    return NextResponse.json(
      { ...resumen, evolucion: ejercicio ? loadEvolution(series, ejercicio) : null },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json({ error: "No se pudieron calcular las estadísticas" }, { status: 500 });
  }
}
