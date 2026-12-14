import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import type { McpData, Rango } from "@/lib/mcp/data";
import type { SerieRow, SesionRow } from "@/lib/stats/training";

/**
 * Postgres local (PGlite, en memoria) que imita lo imprescindible de
 * Supabase: roles anon/authenticated/service_role, auth.uid()/auth.jwt()
 * leyendo request.jwt.claims y un esquema base con RLS "solo filas propias".
 *
 * SUPUESTO: las políticas base de producción no son visibles desde aquí; se
 * aproximan con las mínimas que la app necesita. Las migraciones nuevas se
 * aplican TAL CUAL desde supabase/migrations.
 * Datos 100 % ficticios.
 */

export const PG_IDS = {
  a: "aaaaaaaa-0000-4000-8000-00000000000a",
  b: "bbbbbbbb-0000-4000-8000-00000000000b",
  coach: "cccccccc-0000-4000-8000-00000000000c",
  press: "e0000000-0000-4000-8000-000000000001",
  sentadilla: "e0000000-0000-4000-8000-000000000002",
  sesA1: "5a000000-0000-4000-8000-000000000001",
  sesA2: "5a000000-0000-4000-8000-000000000002",
  sesA3: "5a000000-0000-4000-8000-000000000003",
  sesB1: "5b000000-0000-4000-8000-000000000001",
};

const BASE = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator noinherit login;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

create table public.user_profiles (user_id uuid primary key, is_antifragil boolean default false, peso_kg numeric);
create table public.entrenos_antifragil (id uuid primary key default gen_random_uuid(), user_id uuid not null, nombre text);
create table public.sesiones (
  id uuid primary key default gen_random_uuid(), user_id uuid not null, entreno_id uuid, fecha date not null,
  completada boolean not null default false, duracion_minutos int, rpe int, origen text default 'usuario', comentario text
);
create table public.series_realizadas (
  id uuid primary key default gen_random_uuid(), sesion_id uuid not null references public.sesiones(id),
  ejercicio_catalogo_id uuid, numero_serie int not null, peso numeric, repeticiones int, completada boolean default true
);
create table public.ejercicios (id uuid primary key, nombre text not null, grupo_muscular text);
create table public.wellness_entries (id uuid primary key default gen_random_uuid(), user_id uuid not null, dolor int);

alter table public.user_profiles enable row level security;
alter table public.entrenos_antifragil enable row level security;
alter table public.sesiones enable row level security;
alter table public.series_realizadas enable row level security;
alter table public.ejercicios enable row level security;
alter table public.wellness_entries enable row level security;

create policy own_profile on public.user_profiles for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_entrenos on public.entrenos_antifragil for select to authenticated using (user_id = auth.uid());
create policy own_sesiones on public.sesiones for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_series on public.series_realizadas for all to authenticated
  using (exists (select 1 from public.sesiones s where s.id = sesion_id and s.user_id = auth.uid()))
  with check (exists (select 1 from public.sesiones s where s.id = sesion_id and s.user_id = auth.uid()));
create policy catalogo on public.ejercicios for select to authenticated using (true);
create policy own_wellness on public.wellness_entries for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;

-- Réplica de un RIESGO típico (no del código real, cuyo cuerpo no está en el
-- repo): función SECURITY DEFINER que no comprueba quién pregunta.
create function public.get_acwr(p_user_id uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(duracion_minutos * coalesce(rpe, 0)), 0)::numeric from public.sesiones where user_id = p_user_id and completada
$$;
grant execute on function public.get_acwr(uuid) to anon, authenticated;
-- Vista sin security_invoker: se lee con permisos del propietario (sin RLS).
create view public.v_resumen_sesiones as select user_id, count(*)::int as n from public.sesiones group by user_id;
grant select on public.v_resumen_sesiones to authenticated;

create schema storage;
create table storage.buckets (id text primary key, public boolean default false);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
create policy own_objects on storage.objects for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
grant usage on schema storage to anon, authenticated, service_role;
grant select, insert, update, delete on storage.objects to authenticated;
grant select on storage.buckets to authenticated;
`;

const SEED = `
insert into auth.users values ('${PG_IDS.a}', 'cliente.a@example.test'), ('${PG_IDS.b}', 'cliente.b@example.test'), ('${PG_IDS.coach}', 'coach@example.test');
insert into public.user_profiles values ('${PG_IDS.a}', true, 80), ('${PG_IDS.b}', true, 60);
insert into public.ejercicios values ('${PG_IDS.press}', 'Press banca', 'Pecho'), ('${PG_IDS.sentadilla}', 'Sentadilla', 'Pierna');
insert into public.sesiones (id, user_id, fecha, completada, duracion_minutos, rpe, origen, comentario) values
  ('${PG_IDS.sesA1}', '${PG_IDS.a}', '2026-11-02', true, 60, 7, 'admin', 'COMENTARIO-PRIVADO-A'),
  ('${PG_IDS.sesA2}', '${PG_IDS.a}', '2026-11-09', true, 55, 8, 'admin', null),
  ('${PG_IDS.sesA3}', '${PG_IDS.a}', '2026-11-16', false, null, null, 'admin', null),
  ('${PG_IDS.sesB1}', '${PG_IDS.b}', '2026-11-10', true, 40, 6, 'usuario', 'COMENTARIO-PRIVADO-B');
insert into public.series_realizadas (sesion_id, ejercicio_catalogo_id, numero_serie, peso, repeticiones, completada) values
  ('${PG_IDS.sesA1}', '${PG_IDS.press}', 1, 60, 8, true),
  ('${PG_IDS.sesA1}', '${PG_IDS.sentadilla}', 1, 100, 5, true),
  ('${PG_IDS.sesA2}', '${PG_IDS.press}', 1, 65, 6, true),
  ('${PG_IDS.sesA2}', '${PG_IDS.press}', 2, 70, 2, false),
  ('${PG_IDS.sesA3}', '${PG_IDS.press}', 1, 90, 1, true),
  ('${PG_IDS.sesB1}', '${PG_IDS.press}', 1, 120, 3, true);
insert into public.wellness_entries (user_id, dolor) values ('${PG_IDS.a}', 3);
`;

function migration(name: string) {
  return readFileSync(join(process.cwd(), "docs", "migraciones-pendientes", name), "utf8");
}

export async function createPgSupabase(opts: { mcp?: boolean; acwrFix?: boolean } = {}): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(BASE);
  await db.exec(migration("20261214120000_notas_entrenador.sql"));
  if (opts.mcp !== false) await db.exec(migration("20261214130000_mcp_solo_lectura.sql"));
  if (opts.acwrFix) await db.exec(migration("20261214140000_get_acwr_seguro.sql"));
  await db.exec(SEED);
  await db.exec(`insert into storage.objects (bucket_id, name, owner) values ('fotos', 'a.jpg', '${PG_IDS.a}')`);
  await db.exec(`insert into public.notas_entrenador (cliente_id, autor_id, texto) values ('${PG_IDS.a}', '${PG_IDS.coach}', 'NOTA-PRIVADA-ENTRENADOR')`);
  return db;
}

export type Claims = Record<string, unknown> | null;

/** Ejecuta como PostgREST: rol según claims (anon si null) y request.jwt.claims. */
export async function asRole<T>(db: PGlite, claims: Claims, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [claims ? JSON.stringify(claims) : ""]);
    await tx.exec(claims ? "set local role authenticated" : "set local role anon");
    return fn(tx);
  });
}

/** Simula una petición PostgREST: claims + request.path, pasando por mcp_pre_request(). */
export async function viaApi<T = Record<string, unknown>>(db: PGlite, claims: Claims, path: string, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true), set_config('request.path', $2, true)", [claims ? JSON.stringify(claims) : "", path]);
    await tx.exec(claims ? "set local role authenticated" : "set local role anon");
    await tx.query("select public.mcp_pre_request()");
    return (await tx.query<T>(sql, params)).rows;
  });
}

export async function rows<T = Record<string, unknown>>(db: PGlite, claims: Claims, sql: string, params: unknown[] = []): Promise<T[]> {
  return asRole(db, claims, async (tx) => (await tx.query<T>(sql, params)).rows);
}

export async function grant(db: PGlite, sql: string) {
  await db.exec(sql);
}

/** McpData real contra PGlite: mismas funciones SQL que llama producción vía RPC. */
export function pgMcpData(db: PGlite, claims: Claims): McpData {
  const num = (x: unknown) => (x == null ? null : Number(x));
  return {
    async accessOk() {
      const r = await rows<{ ok: boolean }>(db, claims, "select public.mcp_access_ok() as ok");
      return r[0]?.ok === true;
    },
    async sesiones(r: Rango) {
      const out = await rows<SesionRow>(db, claims, "select * from public.mcp_mis_sesiones($1::date, $2::date)", [r.desde, r.hasta]);
      return out.map((s) => ({ ...s, duracion_minutos: num(s.duracion_minutos), rpe: num(s.rpe) }));
    },
    async series(r: Rango) {
      const out = await rows<SerieRow>(db, claims, "select * from public.mcp_mis_series($1::date, $2::date)", [r.desde, r.hasta]);
      return out.map((s) => ({ ...s, peso: num(s.peso), repeticiones: num(s.repeticiones) as number | null, numero_serie: Number(s.numero_serie) }));
    },
  };
}
