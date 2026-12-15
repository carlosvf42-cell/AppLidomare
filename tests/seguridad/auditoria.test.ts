import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

/** La auditoría corre en Postgres, no modifica nada y señala los riesgos típicos. Datos ficticios. */
const dir = new URL("../../docs/", import.meta.url);
const AUDITORIA = readFileSync(new URL("seguridad/auditoria.sql", dir), "utf8");
const MIG = readFileSync(new URL("migraciones-pendientes/20261215100000_get_acwr_solo_propio.sql", dir), "utf8");

const BASE = `
create role anon nologin; create role authenticated nologin; create role service_role nologin; create role authenticator nologin;
create schema auth; create schema extensions; create schema storage;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
create table storage.buckets (id text primary key, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
insert into storage.buckets values ('avatares', true, null, null), ('privado', false, null, null);
create table public.sesiones (id serial primary key, user_id uuid, carga_dia numeric, completada boolean, comentario text);
alter table public.sesiones enable row level security;
create policy propias on public.sesiones for select to authenticated using (user_id = auth.uid());
create table public.ejercicios (id serial primary key, nombre text);
alter table public.ejercicios enable row level security;
create policy catalogo on public.ejercicios for select to authenticated using (true);
create table public.sin_rls (id int);
grant select on all tables in schema public to authenticated;
create view public.v_resumen as select user_id, count(*) n from public.sesiones group by user_id;
grant select on public.v_resumen to authenticated;
create function public.get_acwr(p_user_id uuid) returns numeric language sql stable security definer as $$
  select coalesce(sum(carga_dia), 0) from sesiones where user_id = p_user_id and completada $$;
insert into public.sesiones (user_id, carga_dia, completada, comentario) values ('aaaaaaaa-0000-4000-8000-00000000000a', 1, true, 'DATO-PRIVADO');
`;

async function auditar(pg: PGlite) {
  const r = await pg.query<{ auditoria: string }>(AUDITORIA);
  return JSON.parse(r.rows[0].auditoria);
}

describe("auditoría de seguridad (solo catálogo)", () => {
  it("señala tabla sin RLS, política abierta, definer expuesto, vista sin invoker y bucket público", async () => {
    const pg = new PGlite();
    await pg.exec(BASE);
    const a = await auditar(pg);
    const h = a.hallazgos;
    expect(h.tablas_sin_rls).toEqual(["public.sin_rls"]);
    expect(h.politicas_abiertas_a_todos.map((p: { tabla: string }) => p.tabla)).toEqual(["public.ejercicios"]);
    expect(h.funciones_definer_expuestas).toEqual([
      expect.objectContaining({ firma: "get_acwr(uuid)", riesgo: "ALTO: recibe un id y no comprueba auth.uid()" }),
    ]);
    expect(h.funciones_definer_sin_search_path).toEqual(["get_acwr(uuid)"]);
    expect(h.vistas_sin_security_invoker).toEqual(["v_resumen"]);
    expect(h.buckets_publicos).toEqual(["avatares"]);
    expect(h.get_acwr.corregida).toBe(false);
    // No contiene filas de usuarios.
    expect(JSON.stringify(a)).not.toContain("DATO-PRIVADO");
  });

  it("tras la corrección: get_acwr deja de ser de riesgo alto y figura como corregida", async () => {
    const pg = new PGlite();
    await pg.exec(BASE);
    await pg.exec(MIG);
    const h = (await auditar(pg)).hallazgos;
    expect(h.get_acwr.corregida).toBe(true);
    expect(h.funciones_definer_expuestas).toEqual([expect.objectContaining({ firma: "get_acwr(uuid)", usa_auth_uid: true, riesgo: "bajo" })]);
    expect(h.funciones_definer_sin_search_path).toEqual([]);
  });

  it("no modifica nada (catálogo idéntico antes y después)", async () => {
    const pg = new PGlite();
    await pg.exec(BASE);
    const huella = async () =>
      (await pg.query("select (select count(*) from pg_class) c, (select count(*) from pg_proc) p, (select count(*) from pg_policy) po, (select string_agg(coalesce(proacl::text,''), ',' order by oid) from pg_proc where pronamespace = 'public'::regnamespace) acl")).rows;
    const antes = await huella();
    await auditar(pg);
    expect(await huella()).toEqual(antes);
  });
});
