import { NextResponse, type NextRequest } from "next/server";
import { bearerToken, requireUser } from "@/lib/auth/guards";
import { createUserClient } from "@/lib/supabase/admin";
import { loadTraining, parseRange, todayLocal } from "@/lib/stats/load";
import { loadEvolution, summarize } from "@/lib/stats/training";

/**
 * Estadísticas del PROPIO usuario. Sin service role: consulta con su token
 * (RLS) y filtrando por su id verificado. No acepta user_id.
 */
export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  const sp = new URL(request.url).searchParams;
  const range = parseRange(sp);
  if (!range) return NextResponse.json({ error: "Rango de fechas no válido" }, { status: 400 });
  try {
    const db = createUserClient(bearerToken(request)!);
    const uid = auth.value.id;
    const [{ sesiones, series }, perfil] = await Promise.all([
      loadTraining(db, uid, range),
      db.from("user_profiles").select("peso_kg").eq("user_id", uid).maybeSingle(),
    ]);
    const resumen = summarize(sesiones, series, { hoy: todayLocal(), pesoCorporal: (perfil.data as { peso_kg?: number | null } | null)?.peso_kg ?? null, ...range });
    const ejercicio = sp.get("ejercicio");
    return NextResponse.json({ ...resumen, evolucion: ejercicio ? loadEvolution(series, ejercicio) : null }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "No se pudieron calcular las estadísticas" }, { status: 500 });
  }
}
