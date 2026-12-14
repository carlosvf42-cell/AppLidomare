import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorld, FakeMailer, TRAINER_EMAIL, IDS, TOKENS, req } from "../helpers/setup";
import type { FakeSupabase } from "../helpers/fakeSupabase";

vi.mock("@/lib/admin", () => ({ isAdmin: (e: string | null | undefined) => (e ?? "").toLowerCase() === "coach@example.test" }));

let world: FakeSupabase;
const mailer = new FakeMailer();
vi.mock("@/lib/supabase/admin", () => ({
  createServiceClient: () => world,
  createAnonServerClient: () => world,
}));
vi.mock("@/lib/auth/emails", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/emails")>()), resendMailer: () => mailer }));

const { inviteClient } = await import("@/lib/auth/invite");
const { POST: invitePOST } = await import("@/app/api/invite/route");
const BASE = "https://app.example.test";

beforeEach(() => {
  world = seedWorld();
  mailer.sent = [];
  mailer.fail = false;
});

const run = (email: unknown, antifragil = true) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  inviteClient({ db: world as any, rawEmail: email, antifragil, baseUrl: BASE, mailer });

describe("invitación de cliente", () => {
  it("alta nueva: devuelve el id real de Auth, provisiona Antifrágil y envía enlace a /auth/confirm", async () => {
    const r = await run("Nuevo.Cliente@Example.test");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const created = world.users.find((u) => u.email === "nuevo.cliente@example.test")!;
    expect(r.id).toBe(created.id);
    expect(r.status).toBe("invited");
    expect(world.table("user_profiles").filter((p) => p.user_id === created.id)).toEqual([
      expect.objectContaining({ user_id: created.id, is_antifragil: true }),
    ]);
    expect(mailer.sent).toHaveLength(1);
    const link = mailer.sent[0].html.match(/href="([^"]+)"/)![1].replace(/&amp;/g, "&");
    const u = new URL(link);
    expect(u.origin + u.pathname).toBe(`${BASE}/auth/confirm`);
    expect(u.searchParams.get("type")).toBe("invite");
    expect(u.searchParams.get("token_hash")).toBe(world.generatedLinks[0].hashed_token);
  });

  it("reintento (enlace caducado / pendiente): mismo id, sin duplicar perfil", async () => {
    const a = await run("pendiente@example.test");
    const b = await run("pendiente@example.test");
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.id).toBe(a.id);
    expect(world.users.filter((u) => u.email === "pendiente@example.test")).toHaveLength(1);
    expect(world.table("user_profiles").filter((p) => p.user_id === a.id)).toHaveLength(1);
    expect(mailer.sent).toHaveLength(2); // cada reintento genera un enlace nuevo
  });

  it("REPRO usuario existente: antes 500; ahora se provisiona sin reinvitar ni enviar correo", async () => {
    const r = await run("otro@example.test");
    expect(r).toMatchObject({ ok: true, id: IDS.outsider, status: "existing", emailSent: false });
    expect(world.table("user_profiles").find((p) => p.user_id === IDS.outsider)?.is_antifragil).toBe(true);
    expect(mailer.sent).toHaveLength(0);
  });

  it("no da de alta a un entrenador como cliente", async () => {
    expect(await run(TRAINER_EMAIL)).toMatchObject({ ok: false, httpStatus: 409 });
  });

  it("email inválido → 400 sin tocar nada", async () => {
    expect(await run("no-email")).toMatchObject({ ok: false, httpStatus: 400 });
    expect(world.generatedLinks).toHaveLength(0);
  });

  it("si falla el correo: el alta queda hecha (502) y el reintento es seguro", async () => {
    mailer.fail = true;
    const r1 = await run("correo.caido@example.test");
    expect(r1).toMatchObject({ ok: false, httpStatus: 502 });
    mailer.fail = false;
    const r2 = await run("correo.caido@example.test");
    expect(r2).toMatchObject({ ok: true, status: "invited" });
    if (!r1.ok && r2.ok) expect(r2.id).toBe(r1.id);
    expect(world.table("user_profiles").filter((p) => p.user_id === (r2.ok ? r2.id : ""))).toHaveLength(1);
  });

  it("error inesperado de Auth → 500 y no provisiona nada", async () => {
    world.failNext.generateLink = { message: "boom", code: "unexpected_failure" };
    const before = world.table("user_profiles").length;
    expect(await run("x@example.test")).toMatchObject({ ok: false, httpStatus: 500 });
    expect(world.table("user_profiles").length).toBe(before);
  });

  it("antifragil=false no toca el perfil", async () => {
    const r = await run("generico@example.test", false);
    expect(r.ok).toBe(true);
    if (r.ok) expect(world.table("user_profiles").some((p) => p.user_id === r.id)).toBe(false);
  });
});

describe("POST /api/invite", () => {
  it("sin token 401, cliente 403", async () => {
    expect((await invitePOST(req("/api/invite", { method: "POST", body: { email: "a@example.test" } }) as never)).status).toBe(401);
    expect((await invitePOST(req("/api/invite", { method: "POST", token: TOKENS.clientA, body: { email: "a@example.test" } }) as never)).status).toBe(403);
  });
  it("ignora cualquier id enviado por el navegador", async () => {
    const res = await invitePOST(
      req("/api/invite", { method: "POST", token: TOKENS.trainer, body: { email: "nuevo2@example.test", id: IDS.outsider, user_id: IDS.outsider } }) as never
    );
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.id).not.toBe(IDS.outsider);
    expect(world.table("user_profiles").find((p) => p.user_id === IDS.outsider)?.is_antifragil).toBe(false);
  });
});
