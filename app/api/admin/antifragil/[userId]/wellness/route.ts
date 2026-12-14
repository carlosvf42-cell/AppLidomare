import { NextResponse, type NextRequest } from "next/server";
import { requireTrainerForClient } from "@/lib/auth/guards";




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
    const today = new Date().toISOString().split("T")[0];

    const { data, error } = await supabase
      .from("wellness_entries")
      .upsert(
        {
          user_id: userId,
          fecha: today,
          sueno: body.sueno,
          fatiga: body.fatiga,
          estres: body.estres,
          animo: body.animo,
          dolor: body.dolor,
          omitido: !!body.omitido,
        },
        { onConflict: "user_id,fecha" }
      )
      .select("id")
      .single();
    if (error || !data) return NextResponse.json({ error: error?.message ?? "Error" }, { status: 500 });
    return NextResponse.json({ id: data.id });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Error desconocido" }, { status: 500 });
  }
}
