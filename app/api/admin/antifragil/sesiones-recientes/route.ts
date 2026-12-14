import { NextResponse, type NextRequest } from "next/server";
import { requireTrainer } from "@/lib/auth/guards";




export async function GET(request: NextRequest) {
  const auth = await requireTrainer(request);
  if (!auth.ok) return auth.response;
  try {
    const supabase = auth.value.db;
    // Solo clientes Antifrágil (la autorización no depende del filtro de la UI).
    const { data: perfiles } = await supabase.from("user_profiles").select("user_id").eq("is_antifragil", true);
    const clienteIds = ((perfiles ?? []) as Array<{ user_id: string }>).map((p) => p.user_id);
    if (clienteIds.length === 0) return NextResponse.json({ sesiones: [] });
    const { data: sesiones, error } = await supabase
      .from("sesiones")
      .select("id, user_id, fecha, rpe, duracion_minutos, tipo_resumen, entreno_id, entrenos_antifragil:entreno_id(nombre)")
      .in("user_id", clienteIds)
      .eq("origen", "admin")
      .eq("completada", true)
      .order("fecha", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(5);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const userIds = Array.from(new Set((sesiones ?? []).map((s: any) => s.user_id)));
    const userInfo: Record<string, { email: string; full_name: string | null }> = {};
    await Promise.all(
      userIds.map(async (uid) => {
        const { data } = await supabase.auth.admin.getUserById(uid);
        if (data?.user) {
          userInfo[uid] = {
            email: data.user.email ?? "",
            full_name: (data.user.user_metadata?.full_name as string | undefined) ?? null,
          };
        }
      })
    );

    const out = (sesiones ?? []).map((s: any) => ({
      id: s.id,
      user_id: s.user_id,
      fecha: s.fecha,
      rpe: s.rpe,
      duracion_minutos: s.duracion_minutos,
      tipo_resumen: s.tipo_resumen,
      entreno_nombre: s.entrenos_antifragil?.nombre ?? null,
      cliente_email: userInfo[s.user_id]?.email ?? "",
      cliente_nombre: userInfo[s.user_id]?.full_name ?? null,
    }));

    return NextResponse.json({ sesiones: out });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Error desconocido" }, { status: 500 });
  }
}
