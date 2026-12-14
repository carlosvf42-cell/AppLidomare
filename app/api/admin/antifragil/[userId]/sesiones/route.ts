import { NextResponse, type NextRequest } from "next/server";
import { requireTrainerForClient } from "@/lib/auth/guards";
import { ACTIVE_WINDOW_MS } from "@/lib/antifragil/activeSessions";




export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ userId: string }> }
) {
  const auth = await requireTrainerForClient(request, (await ctx.params).userId);
  if (!auth.ok) return auth.response;
  try {
    const { userId } = await ctx.params;
    const body = await request.json();
    const supabase = auth.value.db;

    // El wellness solo se enlaza si es de este cliente.
    if (body.wellness_entry_id != null) {
      const { data: w } = await supabase
        .from("wellness_entries")
        .select("id, user_id")
        .eq("id", body.wellness_entry_id)
        .maybeSingle();
      if (!w || w.user_id !== userId) body.wellness_entry_id = null;
    }
    const { data: entreno } = await supabase
      .from("entrenos_antifragil")
      .select("id, user_id")
      .eq("id", body.entreno_id)
      .maybeSingle();
    if (!entreno || entreno.user_id !== userId) {
      return NextResponse.json({ error: "Entreno no encontrado" }, { status: 404 });
    }

    // Si ya hay una sesión abierta RECIENTE de este entreno (la app se cerró
    // a mitad y se vuelve a entrar), la reutilizamos en vez de crear otra.
    // Una pendiente antigua (abandonada) no se reutiliza: el entreno de hoy
    // se guardaría con la fecha de aquel día. Tampoco se borra.
    const { data: abierta } = await supabase
      .from("sesiones")
      .select("id")
      .eq("entreno_id", body.entreno_id)
      .eq("user_id", userId)
      .eq("origen", "admin")
      .eq("completada", false)
      .gte("created_at", new Date(Date.now() - ACTIVE_WINDOW_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (abierta) {
      if (body.wellness_entry_id) {
        await supabase.from("sesiones").update({ wellness_entry_id: body.wellness_entry_id }).eq("id", abierta.id);
      }
      return NextResponse.json({ id: abierta.id });
    }

    const { data: sesion, error } = await supabase
      .from("sesiones")
      .insert({
        user_id: userId,
        dia_id: null,
        entreno_id: body.entreno_id,
        wellness_entry_id: body.wellness_entry_id ?? null,
        completada: false,
        origen: "admin",
      })
      .select("id")
      .single();
    if (error || !sesion) return NextResponse.json({ error: error?.message ?? "No se pudo crear sesión" }, { status: 500 });

    return NextResponse.json({ id: sesion.id });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Error desconocido" }, { status: 500 });
  }
}
