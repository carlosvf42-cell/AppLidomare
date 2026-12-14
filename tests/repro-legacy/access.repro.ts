import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorld, IDS, TOKENS, req, params } from "../helpers/setup";
import type { FakeSupabase } from "../helpers/fakeSupabase";

vi.mock("@/lib/admin", () => ({ isAdmin: (e: string | null | undefined) => (e ?? "").toLowerCase() === "coach@example.test" }));
let world: FakeSupabase;
vi.mock("@supabase/supabase-js", () => ({ createClient: () => world }));
vi.mock("resend", () => ({ Resend: class { emails = { send: async () => ({ error: null }) } } }));
const exchange = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { exchangeCodeForSession: exchange, verifyOtp: vi.fn() } }) }));

const invite = await import("@/app/api/invite/route");
const users = await import("@/app/api/users/route");
const cliente = await import("@/app/api/admin/antifragil/[userId]/route");
const callback = await import("@/app/auth/callback/route");
beforeEach(() => { world = seedWorld(); });

describe("REPRO en f237963 (código anterior)", () => {
  it("invitar a un usuario ya registrado devuelve 500", async () => {
    const r = await invite.POST(req("/api/invite", { method: "POST", token: TOKENS.trainer, body: { email: "otro@example.test" } }) as never);
    console.log("invite existente →", r.status);
    expect(r.status).toBe(500);
  });
  it("el enlace de invitación apunta a action_link (redirect con #access_token a /auth/callback)", async () => {
    await invite.POST(req("/api/invite", { method: "POST", token: TOKENS.trainer, body: { email: "nuevo@example.test" } }) as never);
    console.log("redirectTo →", world.generatedLinks[0].redirectTo);
    expect(world.generatedLinks[0].redirectTo).toContain("/auth/callback?type=invite");
  });
  it("callback sin code/token_hash (invitación implícita) rebota a /login", async () => {
    const r = await callback.GET(new Request("http://localhost:3000/auth/callback?type=invite") as never);
    console.log("callback implícito →", r.headers.get("location"));
    expect(r.headers.get("location")).toBe("http://localhost:3000/login");
  });
  it("PKCE abierto en otro navegador rebota a /login sin explicación", async () => {
    exchange.mockResolvedValueOnce({ data: { session: null }, error: { message: "code verifier not found" } });
    const r = await callback.GET(new Request("http://localhost:3000/auth/callback?code=x&type=recovery") as never);
    console.log("PKCE otro dispositivo →", r.headers.get("location"));
    expect(r.headers.get("location")).toBe("http://localhost:3000/login");
  });
  it("PATCH /api/users acepta un id arbitrario e inventa un perfil", async () => {
    const ghost = "00000000-0000-4000-8000-000000000000";
    const r = await users.PATCH(req("/api/users", { method: "PATCH", token: TOKENS.trainer, body: { id: ghost, is_antifragil: true } }) as never);
    console.log("PATCH id inexistente →", r.status, world.table("user_profiles").some((p: { user_id?: unknown }) => p.user_id === ghost));
    expect(r.status).toBe(200);
  });
  it("el detalle admin devuelve usuarios NO Antifrágil (autorización solo visual)", async () => {
    const r = await cliente.GET(req("/x", { token: TOKENS.trainer }) as never, params({ userId: IDS.outsider }));
    console.log("detalle no-Antifrágil →", r.status);
    expect(r.status).toBe(200);
  });
});
