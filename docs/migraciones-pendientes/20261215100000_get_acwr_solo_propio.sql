-- get_acwr: cada usuario solo puede pedir SU propia carga (ACWR).
-- NO APLICADA. Corrección de seguridad independiente del MCP.
--
-- Problema: la app llama a get_acwr(p_user_id) desde el navegador con el id
-- del propio usuario (components/health/WorkloadChart.tsx). Si la función es
-- SECURITY DEFINER y no comprueba que p_user_id sea quien pregunta, cualquier
-- persona con sesión puede leer la carga de otra cambiando el id.
--
-- Arreglo SIN tocar el cálculo (su cuerpo no está en el repositorio):
--   1. Comprueba que hay UNA sola public.get_acwr con parámetro p_user_id uuid.
--      Si no, aborta sin cambiar nada.
--   2. Guarda una copia (definición completa, permisos, propietario) en
--      lidomare_seguridad.respaldo_funciones.
--   3. Mueve la original a lidomare_seguridad.get_acwr_original (esquema NO
--      expuesto por la API) y le quita EXECUTE a public/anon/authenticated.
--      Si no fijaba search_path, se le fija el que usaba de hecho la API
--      (public, extensions) para que su cálculo no cambie.
--   4. Crea public.get_acwr con la MISMA firma y el mismo tipo de retorno,
--      que solo deja pasar si p_user_id = auth.uid() (o si llama el
--      service_role) y entonces devuelve exactamente lo que devolvía antes.
--
-- Efecto en la app: ninguno (siempre pide su propio id).
-- Efecto en un atacante: error 42501 "No autorizado" al pedir otro id;
-- anónimos sin permiso de ejecución.
-- Reversión exacta: 20261215100000_get_acwr_solo_propio.reversion.sql
-- Procedimiento completo: docs/seguridad/get_acwr.md

begin;

create schema if not exists lidomare_seguridad;
revoke all on schema lidomare_seguridad from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema lidomare_seguridad from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema lidomare_seguridad from authenticated'; end if;
end $$;

create table if not exists lidomare_seguridad.respaldo_funciones (
  id bigint generated always as identity primary key,
  migracion text not null,
  firma text not null,
  propietario text not null,
  security_definer boolean not null,
  search_path_original text[],
  acl_original text[],
  definicion text not null,
  respaldado_en timestamptz not null default now()
);
revoke all on lidomare_seguridad.respaldo_funciones from public;

do $$
declare
  f record;
  n int;
  llamada text;        -- p_x => p_x, ...
  nombres_in text[];
  pos int;
  volatilidad text;
  rol text;
  cuerpo text;
begin
  select count(*) into n
  from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
  where s.nspname = 'public' and p.proname = 'get_acwr';

  if exists (select 1 from lidomare_seguridad.respaldo_funciones where migracion = '20261215100000') then
    raise exception 'Esta corrección ya está aplicada (hay respaldo de 20261215100000). No se cambia nada.';
  end if;
  if n <> 1 then
    raise exception 'Se esperaba exactamente una public.get_acwr y hay %. No se cambia nada; revisa la auditoría.', n;
  end if;

  select p.oid, p.proname, p.prosecdef, p.proretset, p.provolatile, p.proconfig, p.prokind,
         pg_catalog.pg_get_userbyid(p.proowner) as propietario,
         p.proacl::text[] as acl,
         pg_catalog.pg_get_function_arguments(p.oid) as args_decl,
         (select string_agg(pg_catalog.format_type(t, null), ', ' order by o)
            from unnest(p.proargtypes::oid[]) with ordinality u(t, o)) as args_tipos,
         pg_catalog.pg_get_function_result(p.oid) as resultado,
         pg_catalog.pg_get_functiondef(p.oid) as definicion,
         p.proargnames, p.proargmodes, p.proargtypes
  into f
  from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
  where s.nspname = 'public' and p.proname = 'get_acwr';

  if f.prokind <> 'f' then
    raise exception 'get_acwr no es una función normal (prokind=%). No se cambia nada.', f.prokind;
  end if;
  if f.proargmodes is not null and exists (select 1 from unnest(f.proargmodes) m where m not in ('i', 't', 'o')) then
    raise exception 'get_acwr tiene argumentos INOUT/VARIADIC. No se cambia nada; revisa la auditoría.';
  end if;

  -- Argumentos de entrada (sin OUT/TABLE), todos con nombre, y p_user_id uuid.
  if f.proargnames is null then
    raise exception 'get_acwr tiene argumentos sin nombre. No se cambia nada; revisa la auditoría.';
  end if;
  select array_agg(a.nm order by a.ord) into nombres_in
  from unnest(f.proargnames, coalesce(f.proargmodes, array_fill('i'::"char", array[cardinality(f.proargnames)])))
       with ordinality as a(nm, md, ord)
  where a.md = 'i';
  if nombres_in is null or exists (select 1 from unnest(nombres_in) x where x is null or x = '') then
    raise exception 'get_acwr tiene argumentos sin nombre. No se cambia nada; revisa la auditoría.';
  end if;
  pos := array_position(nombres_in, 'p_user_id');
  if pos is null or (select t from unnest(f.proargtypes::oid[]) with ordinality u(t, o) where o = pos) <> 'uuid'::regtype::oid then
    raise exception 'get_acwr no tiene un argumento p_user_id de tipo uuid. No se cambia nada; revisa la auditoría.';
  end if;
  select string_agg(format('%1$I => %1$I', x), ', ' order by o) into llamada
  from unnest(nombres_in) with ordinality u(x, o);

  -- 2. Respaldo.
  insert into lidomare_seguridad.respaldo_funciones (migracion, firma, propietario, security_definer, search_path_original, acl_original, definicion)
  values ('20261215100000', format('get_acwr(%s)', f.args_tipos), f.propietario, f.prosecdef,
          (select array_agg(c) from unnest(f.proconfig) c where c like 'search_path=%'),
          f.acl, f.definicion);

  -- 3. Original fuera de la API y sin EXECUTE para clientes.
  execute format('alter function public.get_acwr(%s) set schema lidomare_seguridad', f.args_tipos);
  execute format('alter function lidomare_seguridad.get_acwr(%s) rename to get_acwr_original', f.args_tipos);
  execute format('revoke all on function lidomare_seguridad.get_acwr_original(%s) from public', f.args_tipos);
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute format('revoke all on function lidomare_seguridad.get_acwr_original(%s) from anon', f.args_tipos);
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute format('revoke all on function lidomare_seguridad.get_acwr_original(%s) from authenticated', f.args_tipos);
  end if;
  if not exists (select 1 from unnest(f.proconfig) c where c like 'search_path=%') then
    -- El que tenía de hecho al llamarse por la API: su cálculo no cambia.
    execute format('alter function lidomare_seguridad.get_acwr_original(%s) set search_path = public, extensions', f.args_tipos);
  end if;

  -- 4. Envoltura con la misma firma.
  volatilidad := case f.provolatile when 'v' then 'volatile' else 'stable' end;
  cuerpo := format($b$
begin
  if p_user_id is null
     or (p_user_id is distinct from (select auth.uid())
         and coalesce((select auth.jwt()) ->> 'role', '') <> 'service_role') then
    raise exception 'No autorizado' using errcode = '42501';
  end if;
  %s
end
$b$,
    case when f.proretset
      then format('return query select * from lidomare_seguridad.get_acwr_original(%s);', llamada)
      else format('return lidomare_seguridad.get_acwr_original(%s);', llamada)
    end);

  execute format(
    'create function public.get_acwr(%s) returns %s language plpgsql %s %s set search_path = %L as %L',
    f.args_decl, f.resultado, volatilidad,
    case when f.prosecdef then 'security definer' else 'security invoker' end,
    '', cuerpo);

  execute format('comment on function public.get_acwr(%s) is %L', f.args_tipos,
    'Envoltura de seguridad (20261215100000): solo el propio usuario (p_user_id = auth.uid()) o service_role. Cálculo en lidomare_seguridad.get_acwr_original.');

  execute format('revoke all on function public.get_acwr(%s) from public', f.args_tipos);
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute format('revoke all on function public.get_acwr(%s) from anon', f.args_tipos);
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute format('grant execute on function public.get_acwr(%s) to authenticated', f.args_tipos);
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute format('grant execute on function public.get_acwr(%s) to service_role', f.args_tipos);
  end if;

  -- Si la original era SECURITY INVOKER, la envoltura también lo es y quien
  -- llama necesita poder ejecutarla (sigue sin estar expuesta por la API).
  if not f.prosecdef then
    foreach rol in array array['authenticated', 'service_role'] loop
      if exists (select 1 from pg_roles where rolname = rol) then
        execute format('grant usage on schema lidomare_seguridad to %I', rol);
        execute format('grant execute on function lidomare_seguridad.get_acwr_original(%s) to %I', f.args_tipos, rol);
      end if;
    end loop;
  end if;

  raise notice 'get_acwr(%) protegida. Era SECURITY %.', f.args_tipos, case when f.prosecdef then 'DEFINER' else 'INVOKER' end;
end
$$;

commit;
