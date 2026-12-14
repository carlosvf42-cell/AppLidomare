import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { proxyDecision } from "@/lib/auth/routing";

export async function proxy(request: NextRequest) {
  // Start with a plain pass-through response; we may replace it if cookies
  // need to be written back after a token refresh.
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          // Write refreshed tokens to the request so downstream server
          // components see them too. NextRequest.cookies.set only takes
          // (name, value) — options are only needed on the response.
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          // Rebuild the response so we can attach cookies to it.
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
          // Prevent CDN caching of responses that carry auth cookies.
          Object.entries(headers ?? {}).forEach(([key, value]) =>
            supabaseResponse.headers.set(key, value)
          );
        },
      },
    }
  );

  // IMPORTANT: call getUser() right after creating the client — no other
  // logic in between. This is what triggers the token refresh when needed.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname, search } = request.nextUrl;
  const decision = proxyDecision({
    pathname,
    search,
    authed: !!user,
    nextParam: request.nextUrl.searchParams.get("next"),
  });

  if (decision.action === "redirect") {
    const redirectResponse = NextResponse.redirect(new URL(decision.to, request.url));
    for (const cookie of supabaseResponse.cookies.getAll()) redirectResponse.cookies.set(cookie);
    redirectResponse.headers.set("Cache-Control", "no-store");
    return redirectResponse;
  }

  return supabaseResponse;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|manifest.json|.*\\.(?:png|svg|ico|jpg|jpeg|webp)$).*)"],
};
