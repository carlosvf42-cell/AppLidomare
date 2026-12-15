/**
 * Doble en memoria de la parte de supabase-js que usan las rutas del
 * servidor. Solo soporta lo necesario para los tests (filtros simples,
 * insert/update/upsert/delete, auth.getUser y auth.admin.*). No intenta
 * emular PostgREST: los embeds (`tabla(col)`) se ignoran y la proyección
 * de columnas se aplica solo a columnas simples.
 *
 * Todos los datos son ficticios (dominio example.test).
 */
import { randomUUID } from "node:crypto";

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

export type FakeUser = {
  id: string;
  email: string;
  email_confirmed_at?: string | null;
  last_sign_in_at?: string | null;
  created_at?: string;
  invited_at?: string | null;
  user_metadata?: Record<string, unknown>;
};

export type GeneratedLink = { type: string; email: string; hashed_token: string; redirectTo?: string };

export class FakeSupabase {
  tables: Record<string, Row[]> = {};
  users: FakeUser[] = [];
  /** token -> userId */
  tokens = new Map<string, string>();
  generatedLinks: GeneratedLink[] = [];
  failNext: Record<string, { message: string; code?: string } | undefined> = {};
  calls: string[] = [];

  table(name: string): Row[] {
    return (this.tables[name] ??= []);
  }

  addUser(u: Partial<FakeUser> & { email: string }, token?: string): FakeUser {
    const user: FakeUser = {
      id: u.id ?? randomUUID(),
      email: u.email,
      email_confirmed_at: u.email_confirmed_at ?? null,
      last_sign_in_at: u.last_sign_in_at ?? null,
      created_at: u.created_at ?? new Date().toISOString(),
      invited_at: u.invited_at ?? null,
      user_metadata: u.user_metadata ?? {},
    };
    this.users.push(user);
    if (token) this.tokens.set(token, user.id);
    return user;
  }

  from(name: string) {
    this.calls.push(`from:${name}`);
    return new Query(this, name);
  }

  /** RPC: delega en `rpcImpl` (p. ej. PGlite con la migración real del MCP). */
  rpcImpl: ((fn: string, args: Record<string, unknown>) => Promise<unknown>) | null = null;
  async rpc(fn: string, args: Record<string, unknown> = {}) {
    this.calls.push(`rpc:${fn}`);
    if (!this.rpcImpl) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn}` } };
    try {
      return { data: await this.rpcImpl(fn, args), error: null };
    } catch (e) {
      return { data: null, error: { code: (e as { code?: string }).code ?? "XX000", message: (e as Error).message } };
    }
  }

  auth = {
    getUser: async (token?: string) => {
      this.calls.push("auth.getUser");
      const id = token ? this.tokens.get(token) : undefined;
      const user = id ? this.users.find((u) => u.id === id) : undefined;
      if (!user) return { data: { user: null }, error: { message: "invalid JWT", status: 401 } };
      return { data: { user }, error: null };
    },
    admin: {
      generateLink: async (params: { type: string; email: string; options?: { redirectTo?: string } }) => {
        this.calls.push(`generateLink:${params.type}`);
        const forced = this.failNext.generateLink;
        if (forced) {
          this.failNext.generateLink = undefined;
          return { data: { user: null, properties: null }, error: forced };
        }
        const email = params.email.toLowerCase();
        let user = this.users.find((u) => u.email.toLowerCase() === email);
        if (params.type === "invite") {
          if (user && user.email_confirmed_at) {
            return {
              data: { user: null, properties: null },
              error: { message: "A user with this email address has already been registered", code: "email_exists", status: 422 },
            };
          }
          if (!user) user = this.addUser({ email, invited_at: new Date().toISOString() });
        } else if (params.type === "recovery") {
          if (!user) return { data: { user: null, properties: null }, error: { message: "User not found", code: "user_not_found", status: 404 } };
        }
        const hashed_token = `hash_${randomUUID()}`;
        this.generatedLinks.push({ type: params.type, email, hashed_token, redirectTo: params.options?.redirectTo });
        return {
          data: {
            user: user!,
            properties: {
              hashed_token,
              action_link: `https://auth.example.test/verify?token=${hashed_token}`,
              verification_type: params.type,
            },
          },
          error: null,
        };
      },
      getUserById: async (id: string) => {
        const user = this.users.find((u) => u.id === id);
        if (!user) return { data: { user: null }, error: { message: "User not found", status: 404 } };
        return { data: { user }, error: null };
      },
      listUsers: async (opts?: { page?: number; perPage?: number }) => {
        const perPage = opts?.perPage ?? 50;
        const page = opts?.page ?? 1;
        const users = this.users.slice((page - 1) * perPage, page * perPage);
        return { data: { users }, error: null };
      },
      deleteUser: async (id: string) => {
        this.calls.push(`deleteUser:${id}`);
        this.users = this.users.filter((u) => u.id !== id);
        return { data: {}, error: null };
      },
    },
  };
}

type Op = "select" | "insert" | "update" | "upsert" | "delete";

class Query implements PromiseLike<{ data: unknown; error: unknown; count?: number | null }> {
  private filters: Filter[] = [];
  private op: Op = "select";
  private payload: Row[] = [];
  private patch: Row = {};
  private onConflict: string | null = null;
  private columns: string | null = null;
  private orderBy: { col: string; asc: boolean }[] = [];
  private lim: number | null = null;
  private rangeFrom: number | null = null;
  private rangeTo: number | null = null;
  private mode: "many" | "single" | "maybeSingle" = "many";
  private returning = false;

  constructor(private db: FakeSupabase, private name: string) {}

  select(cols?: string) {
    if (this.op === "select") this.columns = cols ?? "*";
    else this.returning = true;
    if (this.op !== "select") this.columns = cols ?? "*";
    return this;
  }
  insert(rows: Row | Row[]) {
    this.db.calls.push(`insert:${this.name}`);
    this.op = "insert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  upsert(rows: Row | Row[], opts?: { onConflict?: string }) {
    this.db.calls.push(`upsert:${this.name}`);
    this.op = "upsert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.onConflict = opts?.onConflict ?? "id";
    return this;
  }
  update(patch: Row) {
    this.db.calls.push(`update:${this.name}`);
    this.op = "update";
    this.patch = patch;
    return this;
  }
  delete() {
    this.db.calls.push(`delete:${this.name}`);
    this.op = "delete";
    return this;
  }
  eq(col: string, v: unknown) {
    this.filters.push((r) => r[col] === v);
    return this;
  }
  neq(col: string, v: unknown) {
    this.filters.push((r) => r[col] !== v);
    return this;
  }
  is(col: string, v: unknown) {
    this.filters.push((r) => (r[col] ?? null) === v);
    return this;
  }
  in(col: string, vs: unknown[]) {
    this.filters.push((r) => vs.includes(r[col]));
    return this;
  }
  gte(col: string, v: string | number) {
    this.filters.push((r) => (r[col] as string | number) >= v);
    return this;
  }
  lte(col: string, v: string | number) {
    this.filters.push((r) => (r[col] as string | number) <= v);
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orderBy.push({ col, asc: opts?.ascending ?? true });
    return this;
  }
  limit(n: number) {
    this.lim = n;
    return this;
  }
  range(from: number, to: number) {
    this.rangeFrom = from;
    this.rangeTo = to;
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybeSingle";
    return this;
  }

  private project(r: Row): Row {
    if (!this.columns || this.columns.trim() === "*") return { ...r };
    const out: Row = {};
    for (const raw of this.columns.split(",")) {
      const c = raw.trim();
      if (!c || c.includes("(")) continue; // embeds no soportados
      out[c] = r[c];
    }
    return out;
  }

  private run(): { data: unknown; error: unknown } {
    const forced = this.db.failNext[this.name];
    if (forced) {
      this.db.failNext[this.name] = undefined;
      return { data: null, error: forced };
    }
    const t = this.db.table(this.name);
    const match = (r: Row) => this.filters.every((f) => f(r));
    let rows: Row[] = [];
    if (this.op === "select") {
      rows = t.filter(match);
    } else if (this.op === "insert") {
      rows = this.payload.map((p) => ({ id: randomUUID(), created_at: new Date().toISOString(), ...p }));
      t.push(...rows);
    } else if (this.op === "upsert") {
      const keys = (this.onConflict ?? "id").split(",").map((s) => s.trim());
      rows = this.payload.map((p) => {
        const existing = t.find((r) => keys.every((k) => r[k] === p[k]));
        if (existing) {
          Object.assign(existing, p);
          return existing;
        }
        const nr = { id: randomUUID(), ...p };
        t.push(nr);
        return nr;
      });
    } else if (this.op === "update") {
      rows = t.filter(match);
      for (const r of rows) Object.assign(r, this.patch);
    } else if (this.op === "delete") {
      rows = t.filter(match);
      this.db.tables[this.name] = t.filter((r) => !match(r));
    }
    for (const o of [...this.orderBy].reverse()) {
      rows = [...rows].sort((a, b) => {
        const av = a[o.col] as string | number;
        const bv = b[o.col] as string | number;
        if (av === bv) return 0;
        return (av > bv ? 1 : -1) * (o.asc ? 1 : -1);
      });
    }
    if (this.rangeFrom != null && this.rangeTo != null) rows = rows.slice(this.rangeFrom, this.rangeTo + 1);
    if (this.lim != null) rows = rows.slice(0, this.lim);
    const projected = rows.map((r) => this.project(r));
    if (this.op !== "select" && !this.returning && this.mode === "many") return { data: null, error: null };
    if (this.mode === "single") {
      if (projected.length !== 1) return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" } };
      return { data: projected[0], error: null };
    }
    if (this.mode === "maybeSingle") {
      if (projected.length > 1) return { data: null, error: { message: "multiple rows" } };
      return { data: projected[0] ?? null, error: null };
    }
    return { data: projected, error: null };
  }

  then<T1 = { data: unknown; error: unknown }, T2 = never>(
    onfulfilled?: ((value: { data: unknown; error: unknown }) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null
  ): PromiseLike<T1 | T2> {
    return Promise.resolve()
      .then(() => this.run())
      .then(onfulfilled, onrejected);
  }
}
