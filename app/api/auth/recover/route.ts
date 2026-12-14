import { NextResponse, type NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/admin";
import { requestRecovery } from "@/lib/auth/recovery";
import { resendMailer } from "@/lib/auth/emails";
import { siteUrl } from "@/lib/auth/links";

/** POST { email } — respuesta genérica, sin revelar si el email existe. */
export async function POST(request: NextRequest) {
  let email: unknown = null;
  try {
    email = ((await request.json()) as { email?: unknown })?.email;
  } catch {
    /* cuerpo inválido → respuesta genérica */
  }
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const r = await requestRecovery({
    db: createServiceClient(),
    rawEmail: email,
    ip,
    baseUrl: siteUrl(),
    mailer: resendMailer(),
  });
  return NextResponse.json({ message: r.message }, { status: r.httpStatus, headers: { "Cache-Control": "no-store" } });
}
