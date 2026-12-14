import { describe, expect, it, vi } from "vitest";

const exchange = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { exchangeCodeForSession: exchange } }) }));
const { GET } = await import("@/app/auth/callback/route");

const go = async (qs: string) => {
  const r = await GET(new Request(`http://localhost:3000/auth/callback${qs}`) as never);
  return { status: r.status, loc: r.headers.get("location") ?? "" };
};

describe("/auth/callback", () => {
  it("REPRO: invitación implícita sin parámetros ya no acaba en /login → /auth/confirm (el navegador conserva #access_token)", async () => {
    const r = await go("?type=invite");
    expect(r.loc).toBe("http://localhost:3000/auth/confirm?type=invite");
  });
  it("token_hash no se consume en GET: se delega a /auth/confirm", async () => {
    const r = await go("?token_hash=hash_abcdef123&type=recovery");
    expect(new URL(r.loc).pathname).toBe("/auth/confirm");
    expect(new URL(r.loc).searchParams.get("token_hash")).toBe("hash_abcdef123");
  });
  it("PKCE fallido (otro navegador) → explicación en /auth/confirm, no login mudo", async () => {
    exchange.mockResolvedValueOnce({ data: { session: null }, error: { message: "code verifier not found" } });
    const r = await go("?code=abc&type=recovery");
    expect(r.loc).toBe("http://localhost:3000/auth/confirm?type=recovery&error=pkce");
  });
  it("PKCE correcto de recuperación → /auth/update-password", async () => {
    exchange.mockResolvedValueOnce({ data: { session: { amr: [{ method: "recovery" }] } }, error: null });
    expect((await go("?code=abc")).loc).toBe("http://localhost:3000/auth/update-password");
  });
});
