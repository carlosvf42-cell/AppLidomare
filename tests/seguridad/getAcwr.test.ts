import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

/**
 * Corrección de get_acwr sobre Postgres real (PGlite) con roles y auth.uid()
 * como en Supabase. El cuerpo real de get_acwr no está en el repositorio:
 * se prueban varias formas plausibles (definer sin search_path y con tablas
 * sin cualificar, con valor por defecto y JSON, que devuelve filas, invoker).
 * Datos 100 % ficticios.
 */

const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const dir = new URL("../../docs/migraciones-pendientes/", import.meta.url);
const MIG = readFileSync(new URL("20261215100000_get_acwr_solo_propio.sql", dir), "utf8");
const REV = readFileSync(new URL("20261215100000_get_acwr_solo_propio.reversion.sql", dir), "utf8");

const BASE = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema extensions;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
grant usage on schema auth, public, extensions to anon, authenticated, service_role;
create table public.sesiones (id serial primary key, user_id uuid not null, fecha date not null, completada boolean not null, carga_dia numeric);
alter table public.sesiones enable row level security;
create policy propias on public.sesiones for select to authenticated using (user_id = auth.uid());
grant select on public.sesiones to authenticated;
grant all on public.sesiones to service_role;
insert into public.sesiones (user_id, fecha, completada, carga_dia) values
  ('${A}', '2026-12-01', true, 400), ('${A}', '2026-12-08', true, 500), ('${A}', '2026-12-10', false, 999),
  ('${B}', '2026-12-02', true, 300);
`;

/** Formas posibles de la función real. */
const VARIANTES: Record<string, string> = {
  // Riesgo típico: definer, sin search_path, tabla sin cualificar.
  definer_numeric: `create function public.get_acwr(p_user_id uuid) returns numeric language sql stable security definer as $$
    select coalesce(sum(carga_dia), 0) from sesiones where user_id = p_user_id and completada $$;
    grant execute on function public.get_acwr(uuid) to anon, authenticated;`,
  // JSON, parámetro extra con valor por defecto y search_path fijado.
  definer_json_default: `create function public.get_acwr(p_user_id uuid, p_dias int default 28) returns json language plpgsql stable security definer set search_path = public as $$
    begin return json_build_object('acwr', round((select coalesce(sum(carga_dia), 0) from sesiones where user_id = p_user_id and completada) / 450.0, 2), 'dias', p_dias); end $$;`,
  // Devuelve filas.
  definer_tabla: `create function public.get_acwr(p_user_id uuid) returns table(fecha date, carga numeric) language sql stable security definer as $$
    select fecha, carga_dia from sesiones where user_id = p_user_id and completada order by fecha $$;
    grant execute on function public.get_acwr(uuid) to authenticated;`,
  // Ya era invoker (depende de la RLS).
  invoker: `create function public.get_acwr(p_user_id uuid) returns numeric language sql stable as $$
    select coalesce(sum(carga_dia), 0) from public.sesiones where user_id = p_user_id and completada $$;`,
};

/** Como el editor SQL de Supabase: si el script falla, se deshace entero. */
async function falla(pg: PGlite, sql: string, error: RegExp) {
  await expect(pg.exec(sql)).rejects.toThrow(error);
  await pg.exec("rollback");
}

async function db(variante: string) {
  const pg = new PGlite();
  await pg.exec(BASE);
  await pg.exec(VARIANTES[variante]);
  return pg;
}

/** Ejecuta como lo haría PostgREST: rol y claims del JWT, search_path de la API. */
async function como(pg: PGlite, quien: { role: "anon" | "authenticated" | "service_role"; sub?: string }, sql: string, params: unknown[] = []) {
  return pg.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(quien.sub ? { role: quien.role, sub: quien.sub } : { role: quien.role })]);
    await tx.exec(`set local search_path = public, extensions; set local role ${quien.role}`);
    return (await tx.query(sql, params)).rows as Record<string, unknown>[];
  });
}

const llamar = (pg: PGlite, quien: Parameters<typeof como>[1], de: string, variante: string) =>
  como(pg, quien, variante === "definer_tabla" ? "select * from public.get_acwr($1)" : "select public.get_acwr($1) as v", [de]);

const estado = async (pg: PGlite) =>
  (
    await pg.query<{ n: string; def: string; acl: string[] | null; cfg: string[] | null; sec: boolean }>(
      // Permisos EFECTIVOS como conjunto: NULL = acldefault (owner + PUBLIC); el orden no importa.
      `select n.nspname || '.' || p.proname as n, pg_get_functiondef(p.oid) as def,
              (select array_agg(x order by x) from unnest(coalesce(p.proacl, acldefault('f', p.proowner))::text[]) x) as acl, p.proconfig as cfg, p.prosecdef as sec
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname in ('get_acwr', 'get_acwr_original') order by 1`
    )
  ).rows;

describe.each(Object.keys(VARIANTES))("get_acwr (%s)", (variante) => {
  it("antes: con un id ajeno se leen datos de otra persona (riesgo)", async () => {
    const pg = await db(variante);
    const r = await llamar(pg, { role: "authenticated", sub: B }, A, variante);
    if (variante === "invoker") expect(JSON.stringify(r)).toMatch(/"v":"?0/); // la RLS ya lo protegía
    else expect(JSON.stringify(r)).toMatch(/900|400|500|2\b/);
  });

  it("después: el propio usuario obtiene EXACTAMENTE lo mismo; otro id → 42501; anónimo sin permiso", async () => {
    const pg = await db(variante);
    const antes = await llamar(pg, { role: "authenticated", sub: A }, A, variante);
    await pg.exec(MIG);
    const despues = await llamar(pg, { role: "authenticated", sub: A }, A, variante);
    expect(despues).toEqual(antes);
    await expect(llamar(pg, { role: "authenticated", sub: B }, A, variante)).rejects.toMatchObject({ code: "42501" });
    await expect(llamar(pg, { role: "anon" }, A, variante)).rejects.toThrow(/permission denied/);
    // La original queda fuera de la API (esquema no expuesto). Si era definer,
    // ni siquiera es ejecutable por clientes; si era invoker, sigue bajo la RLS.
    const directa = como(pg, { role: "authenticated", sub: B }, "select lidomare_seguridad.get_acwr_original($1) as v", [A]);
    if (variante === "invoker") expect(JSON.stringify(await directa)).toMatch(/"v":"?0/);
    else await expect(directa).rejects.toThrow(/permission denied/);
    // El servidor (service_role) puede seguir usándola.
    expect(await llamar(pg, { role: "service_role" }, A, variante)).toEqual(antes);
  });

  it("valores por defecto y firma intactos", async () => {
    const pg = await db(variante);
    const firma = async () => (await pg.query<{ a: string; r: string }>("select pg_get_function_arguments(p.oid) a, pg_get_function_result(p.oid) r from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='get_acwr'")).rows;
    const antes = await firma();
    await pg.exec(MIG);
    expect(await firma()).toEqual(antes);
  });

  it("reversión: vuelve exactamente al estado original (definición, permisos, search_path)", async () => {
    const pg = await db(variante);
    const original = await estado(pg);
    await pg.exec(MIG);
    expect(await estado(pg)).not.toEqual(original);
    await pg.exec(REV);
    expect(await estado(pg)).toEqual(original);
    expect((await pg.query("select 1 from pg_namespace where nspname = 'lidomare_seguridad'")).rows).toHaveLength(0);
  });
});

describe("salvaguardas de la migración", () => {
  it("dos veces: la segunda aborta sin cambiar nada", async () => {
    const pg = await db("definer_numeric");
    await pg.exec(MIG);
    const tras1 = await estado(pg);
    await falla(pg, MIG, /ya está aplicada/);
    expect(await estado(pg)).toEqual(tras1);
  });

  it("firma inesperada (sin p_user_id uuid) o varias sobrecargas: aborta sin cambiar nada", async () => {
    const pg = new PGlite();
    await pg.exec(BASE);
    await pg.exec("create function public.get_acwr(p_id text) returns int language sql as $$ select 1 $$;");
    const antes = await estado(pg);
    await falla(pg, MIG, /p_user_id de tipo uuid/);
    expect(await estado(pg)).toEqual(antes);
    expect((await pg.query("select 1 from pg_namespace where nspname = 'lidomare_seguridad'")).rows).toHaveLength(0);

    await pg.exec("create function public.get_acwr(p_user_id uuid) returns int language sql as $$ select 2 $$;");
    await falla(pg, MIG, /exactamente una/);
  });

  it("sin la función: aborta", async () => {
    const pg = new PGlite();
    await pg.exec(BASE);
    await falla(pg, MIG, /exactamente una public.get_acwr y hay 0/);
  });

  it("reversión sin migración previa: aborta sin cambiar nada", async () => {
    const pg = await db("definer_numeric");
    const antes = await estado(pg);
    await falla(pg, REV, /no se aplicó|No hay respaldo/);
    expect(await estado(pg)).toEqual(antes);
  });
});
