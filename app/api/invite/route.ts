import { NextResponse, type NextRequest } from "next/server";
import { requireTrainer } from "@/lib/auth/guards";
import { inviteClient } from "@/lib/auth/invite";
import { resendMailer } from "@/lib/auth/emails";
import { siteUrl } from "@/lib/auth/links";

/**
 * POST { email, antifragil?: boolean (por defecto true) }
 * Devuelve { ok, id, status: "invited" | "existing", emailSent }.
 * El id lo decide Supabase Auth; el cuerpo no admite ids.
 */
export async function POST(request: NextRequest) {
  const auth = await requireTrainer(request);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON no válido" }, { status: 400 });
  }
  const b = (body ?? {}) as { email?: unknown; antifragil?: unknown };
  const result = await inviteClient({
    db: auth.value.db,
    rawEmail: b.email,
    antifragil: b.antifragil !== false,
    baseUrl: siteUrl(),
    mailer: resendMailer(),
  });
  if (!result.ok) {
    console.error("[invite] fallo", { status: result.httpStatus });
    return NextResponse.json({ error: result.error, id: result.id ?? null }, { status: result.httpStatus });
  }
  return NextResponse.json(result);
}
