/**
 * Fixtures 100% ficticias (dominio example.test). Ningún dato real.
 */
import { FakeSupabase } from "./fakeSupabase";

export const TRAINER_EMAIL = "coach@example.test";
export const IDS = {
  trainer: "11111111-1111-4111-8111-111111111111",
  clientA: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  clientB: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  outsider: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
};
export const TOKENS = { trainer: "tok-trainer", clientA: "tok-a", clientB: "tok-b", outsider: "tok-out" };

export function seedWorld(): FakeSupabase {
  const db = new FakeSupabase();
  db.addUser({ id: IDS.trainer, email: TRAINER_EMAIL, email_confirmed_at: "2026-01-01T00:00:00Z" }, TOKENS.trainer);
  db.addUser({ id: IDS.clientA, email: "cliente.a@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" }, TOKENS.clientA);
  db.addUser({ id: IDS.clientB, email: "cliente.b@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" }, TOKENS.clientB);
  db.addUser({ id: IDS.outsider, email: "otro@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" }, TOKENS.outsider);
  db.table("user_profiles").push(
    { user_id: IDS.clientA, is_antifragil: true },
    { user_id: IDS.clientB, is_antifragil: true },
    { user_id: IDS.outsider, is_antifragil: false }
  );
  return db;
}

export function req(url: string, init: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return new Request(new URL(url, "http://localhost:3000"), {
    method: init.method ?? "GET",
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

export function params<T extends Record<string, string>>(p: T) {
  return { params: Promise.resolve(p) };
}

export class FakeMailer {
  sent: Array<{ to: string; subject: string; html: string }> = [];
  fail = false;
  async send(m: { to: string; subject: string; html: string }) {
    if (this.fail) return { ok: false, error: "smtp down" };
    this.sent.push(m);
    return { ok: true };
  }
}
