import { describe, expect, it } from "vitest";
import { confirmLink, destinationForOtp, normalizeEmail, planConfirm, safeNextPath, siteUrl } from "@/lib/auth/links";
import { proxyDecision } from "@/lib/auth/routing";

describe("planConfirm (qué hacer al abrir un enlace)", () => {
  it("enlace nuevo con token_hash → pide confirmación explícita (no se consume en GET)", () => {
    expect(planConfirm("https://app.example.test/auth/confirm?token_hash=hash_abcdef123&type=invite")).toEqual({
      kind: "otp",
      tokenHash: "hash_abcdef123",
      type: "invite",
    });
  });
  it("REPRO: enlace antiguo de invitación con #access_token se resuelve en cliente", () => {
    const p = planConfirm("https://app.example.test/auth/confirm?type=invite#access_token=AT&refresh_token=RT&type=invite");
    expect(p).toEqual({ kind: "implicit", accessToken: "AT", refreshToken: "RT", type: "invite" });
  });
  it("REPRO: enlace consumido por un escáner (#error_code=otp_expired) → mensaje de caducado, no login mudo", () => {
    const p = planConfirm("https://app.example.test/login#error=access_denied&error_code=otp_expired&error_description=x");
    expect(p).toMatchObject({ kind: "error", reason: "expired" });
  });
  it("REPRO: PKCE abierto en otro navegador (móvil) → razón 'device'", () => {
    expect(planConfirm("https://app.example.test/auth/confirm?type=recovery&error=pkce")).toMatchObject({ kind: "error", reason: "device", type: "recovery" });
  });
  it("token_hash sin tipo o con caracteres raros → inválido", () => {
    expect(planConfirm("https://x.test/auth/confirm?token_hash=abc").kind).toBe("error");
    expect(planConfirm("https://x.test/auth/confirm?token_hash=%3Cscript%3E&type=invite").kind).toBe("error");
    expect(planConfirm("https://x.test/auth/confirm?token_hash=hash_abcdef123&type=admin").kind).toBe("error");
  });
  it("destinos por tipo", () => {
    expect(destinationForOtp("invite")).toBe("/auth/set-password");
    expect(destinationForOtp("recovery")).toBe("/auth/update-password");
    expect(destinationForOtp("magiclink")).toBe("/");
  });
});

describe("enlaces y redirecciones seguras", () => {
  it("safeNextPath bloquea redirecciones abiertas", () => {
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "javascript:alert(1)", "/login?next=/x", "/x\r\nSet-Cookie: a"]) {
      expect(safeNextPath(bad)).toBe("/");
    }
    expect(safeNextPath("/admin/antifragil?iniciar=1")).toBe("/admin/antifragil?iniciar=1");
  });
  it("siteUrl ignora valores no https y quita la barra final", () => {
    expect(siteUrl({ NEXT_PUBLIC_SITE_URL: "https://app.example.test/" })).toBe("https://app.example.test");
    expect(siteUrl({ NEXT_PUBLIC_SITE_URL: "http://evil.test" })).toBe("https://app-lidomare.vercel.app");
    expect(siteUrl({ NEXT_PUBLIC_SITE_URL: "http://localhost:3000" })).toBe("http://localhost:3000");
  });
  it("confirmLink apunta a /auth/confirm con token_hash y tipo", () => {
    const u = new URL(confirmLink("https://app.example.test", "hash_123456789", "recovery"));
    expect(u.pathname).toBe("/auth/confirm");
    expect(u.searchParams.get("token_hash")).toBe("hash_123456789");
    expect(u.searchParams.get("type")).toBe("recovery");
  });
  it("normalizeEmail", () => {
    expect(normalizeEmail("  Cliente.A@Example.TEST ")).toBe("cliente.a@example.test");
    expect(normalizeEmail("no-es-email")).toBeNull();
    expect(normalizeEmail(42)).toBeNull();
  });
});

describe("proxyDecision", () => {
  const d = (pathname: string, authed: boolean, search = "", next: string | null = null) =>
    proxyDecision({ pathname, search, authed, nextParam: next });
  it("REPRO: con otra sesión abierta, abrir el enlace de invitación NO redirige a / (antes /login → / perdía el token)", () => {
    expect(d("/auth/confirm", true)).toEqual({ action: "next" });
    expect(d("/auth/callback", true)).toEqual({ action: "next" });
  });
  it("sin sesión → login conservando destino interno", () => {
    expect(d("/progreso", false, "?desde=2026-01-01")).toEqual({
      action: "redirect",
      to: "/login?next=%2Fprogreso%3Fdesde%3D2026-01-01",
    });
    expect(d("/", false)).toEqual({ action: "redirect", to: "/login" });
  });
  it("conserva la revisión de importación al iniciar sesión y volver", () => {
    const next = "/oauth/importar?id=51515151-5151-4515-8515-515151515151";
    expect(d("/oauth/importar", false, next.split("?").slice(1).map(x=>"?"+x).join(""))).toEqual({action:"redirect",to:"/login?next="+encodeURIComponent(next)});
    expect(d("/login", true, "", next)).toEqual({action:"redirect",to:next});
  });
  it("con sesión en /login → destino seguro", () => {
    expect(d("/login", true, "", "//evil.test")).toEqual({ action: "redirect", to: "/" });
    expect(d("/login", true, "", "/admin/antifragil")).toEqual({ action: "redirect", to: "/admin/antifragil" });
  });
  it("rutas públicas", () => {
    for (const p of ["/login", "/auth/confirm", "/auth/set-password", "/auth/update-password", "/citas/asesoramiento", "/.well-known/oauth-protected-resource"]) {
      expect(d(p, false)).toEqual({ action: "next" });
    }
  });
});
