import { NextResponse, type NextRequest } from "next/server";
import { requireTrainer } from "@/lib/auth/guards";
import { listAntifragilClients } from "@/lib/antifragil/clientes";

export async function GET(request: NextRequest) {
  const auth = await requireTrainer(request);
  if (!auth.ok) return auth.response;
  try {
    const clientes = await listAntifragilClients(auth.value.db);
    return NextResponse.json({ clientes }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "No se pudieron cargar los clientes" }, { status: 500 });
  }
}
