import { createClient } from "@/lib/supabase/server";
import { NextResponse, type NextRequest } from "next/server";
import { destinationForOtp, isOtpType } from "@/lib/auth/links";

/**
 * Compatibilidad con enlaces de Supabase ya enviados.
 * - ?code= (PKCE): se canjea aquí (la cookie del verificador está en este
 *   navegador). Si falla —enlace abierto en otro navegador/móvil— se explica
 *   en /auth/confirm en vez de rebotar al login sin mensaje.
 * - ?token_hash=: NO se verifica en un GET (los escáneres de enlaces del
 *   correo lo consumirían); se delega en /auth/confirm, que pide un toque.
 * - Sin parámetros (enlaces antiguos con #access_token): el fragmento no
 *   llega al servidor; se redirige a /auth/confirm y el navegador conserva
 *   el fragmento en la redirección.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const typeRaw = url.searchParams.get("type");
  const type = isOtpType(typeRaw) ? typeRaw : null;

  const confirm = new URL("/auth/confirm", url.origin);
  if (type) confirm.searchParams.set("type", type);

  if (tokenHash) {
    confirm.searchParams.set("token_hash", tokenHash);
    return noStore(NextResponse.redirect(confirm));
  }

  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error && data.session) {
      const amr = (data.session as unknown as { amr?: { method: string }[] }).amr;
      const isRecovery = type === "recovery" || !!amr?.some((a) => a.method === "recovery");
      const isInvite = type === "invite" || !!amr?.some((a) => a.method === "invite");
      const dest = isRecovery ? destinationForOtp("recovery") : isInvite ? destinationForOtp("invite") : "/";
      return noStore(NextResponse.redirect(new URL(dest, url.origin)));
    }
    confirm.searchParams.set("error", "pkce");
    return noStore(NextResponse.redirect(confirm));
  }

  return noStore(NextResponse.redirect(confirm));
}

function noStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "no-store");
  return res;
}
