import { safeNextPath } from "@/lib/auth/links";

/** Rutas accesibles sin sesión. /auth/* incluye confirm, callback y contraseñas. */
export function isPublicPath(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname.startsWith("/login/") ||
    pathname.startsWith("/auth/") ||
    pathname.startsWith("/.well-known/") ||
    pathname.startsWith("/citas/asesoramiento")
  );
}

export type ProxyDecision = { action: "next" } | { action: "redirect"; to: string };

/** Decisión del proxy (pura): `to` es ruta relativa con query. */
export function proxyDecision(input: { pathname: string; search: string; authed: boolean; nextParam: string | null }): ProxyDecision {
  const { pathname, search, authed } = input;
  if (!authed && !isPublicPath(pathname)) {
    const back = safeNextPath(pathname + search, "/");
    return { action: "redirect", to: back === "/" ? "/login" : `/login?next=${encodeURIComponent(back)}` };
  }
  if (authed && (pathname === "/login" || pathname.startsWith("/login/"))) {
    return { action: "redirect", to: safeNextPath(input.nextParam, "/") };
  }
  return { action: "next" };
}
