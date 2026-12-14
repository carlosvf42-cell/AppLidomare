import { beforeEach, describe, expect, it } from "vitest";
import { FixedWindowLimiter, GENERIC_RECOVERY_MESSAGE, requestRecovery } from "@/lib/auth/recovery";
import { seedWorld, FakeMailer } from "../helpers/setup";
import type { FakeSupabase } from "../helpers/fakeSupabase";

let world: FakeSupabase;
let mailer: FakeMailer;
const lim = () => ({ email: new FixedWindowLimiter(3, 60_000), ip: new FixedWindowLimiter(10, 60_000) });
beforeEach(() => {
  world = seedWorld();
  mailer = new FakeMailer();
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ask = (email: unknown, limiters = lim(), ip = "203.0.113.5") => requestRecovery({ db: world as any, rawEmail: email, ip, baseUrl: "https://app.example.test", mailer, limiters });

describe("recuperación de contraseña", () => {
  it("email registrado → enlace token_hash a /auth/confirm (válido en cualquier dispositivo)", async () => {
    const r = await ask("Cliente.A@example.test");
    expect(r).toEqual({ httpStatus: 200, message: GENERIC_RECOVERY_MESSAGE, sent: true });
    const link = new URL(mailer.sent[0].html.match(/href="([^"]+)"/)![1].replace(/&amp;/g, "&"));
    expect(link.pathname).toBe("/auth/confirm");
    expect(link.searchParams.get("type")).toBe("recovery");
    expect(link.searchParams.get("code")).toBeNull(); // sin PKCE
  });
  it("email desconocido → misma respuesta, sin correo (no enumera)", async () => {
    const r = await ask("nadie@example.test");
    expect(r).toEqual({ httpStatus: 200, message: GENERIC_RECOVERY_MESSAGE, sent: false });
    expect(mailer.sent).toHaveLength(0);
  });
  it("limita por email (respuesta genérica) y por IP (429)", async () => {
    const l = lim();
    for (let i = 0; i < 3; i++) await ask("cliente.a@example.test", l);
    expect((await ask("cliente.a@example.test", l)).sent).toBe(false);
    expect(mailer.sent).toHaveLength(3);
    const l2 = { email: new FixedWindowLimiter(100, 60_000), ip: new FixedWindowLimiter(2, 60_000) };
    await ask("a@example.test", l2);
    await ask("b@example.test", l2);
    expect((await ask("c@example.test", l2)).httpStatus).toBe(429);
  });
});
