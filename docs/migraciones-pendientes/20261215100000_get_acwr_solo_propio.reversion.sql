-- REVERSIÓN de 20261215100000_get_acwr_solo_propio.sql
-- Deja get_acwr EXACTAMENTE como estaba: misma función (no se recrea, se
-- devuelve a su sitio), mismo nombre y esquema, mismo search_path y mismos
-- permisos. OJO: vuelve a abrir el riesgo que corrige la migración. Úsala
-- solo si el gráfico de carga deja de funcionar, y avisa antes.
--
-- Si algo no cuadra (no hay respaldo, falta la original…), aborta sin cambiar nada.

begin;

do $$
declare
  r record;
  tipos text;
  g text;
  quedan int;
begin
  if to_regclass('lidomare_seguridad.respaldo_funciones') is null then
    raise exception 'No existe el respaldo: la corrección no se aplicó. No se cambia nada.';
  end if;
  select * into r from lidomare_seguridad.respaldo_funciones where migracion = '20261215100000' order by id desc limit 1;
  if r is null then
    raise exception 'No hay respaldo de 20261215100000. No se cambia nada.';
  end if;

  tipos := substring(r.firma from '^get_acwr\((.*)\)$');
  if to_regprocedure(format('lidomare_seguridad.get_acwr_original(%s)', tipos)) is null then
    raise exception 'No se encuentra lidomare_seguridad.get_acwr_original(%). No se cambia nada.', tipos;
  end if;

  -- 1. Quitar la envoltura.
  execute format('drop function if exists public.get_acwr(%s)', tipos);

  -- 2. Devolver la original a su sitio y nombre.
  execute format('alter function lidomare_seguridad.get_acwr_original(%s) rename to get_acwr', tipos);
  execute format('alter function lidomare_seguridad.get_acwr(%s) set schema public', tipos);

  -- 3. search_path como estaba.
  if r.search_path_original is null then
    execute format('alter function public.get_acwr(%s) reset search_path', tipos);
  end if;

  -- 4. Permisos como estaban (NULL = permisos por defecto: EXECUTE para PUBLIC).
  execute format('revoke all on function public.get_acwr(%s) from public', tipos);
  foreach g in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = g) then
      execute format('revoke all on function public.get_acwr(%s) from %I', tipos, g);
    end if;
  end loop;
  if r.acl_original is null then
    execute format('grant execute on function public.get_acwr(%s) to public', tipos);
  else
    for g in
      select distinct case when (e).grantee = 0 then 'public' else pg_catalog.pg_get_userbyid((e).grantee) end
      from (select aclexplode(r.acl_original::aclitem[]) as e) x
      where (e).privilege_type = 'EXECUTE'
    loop
      if g = 'public' then
        execute format('grant execute on function public.get_acwr(%s) to public', tipos);
      else
        execute format('grant execute on function public.get_acwr(%s) to %I', tipos, g);
      end if;
    end loop;
  end if;

  -- 5. Permisos auxiliares que pudo dar la migración.
  foreach g in array array['authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = g) then
      execute format('revoke all on schema lidomare_seguridad from %I', g);
    end if;
  end loop;

  delete from lidomare_seguridad.respaldo_funciones where migracion = '20261215100000';
  select count(*) into quedan from lidomare_seguridad.respaldo_funciones;
  if quedan = 0 then
    drop table lidomare_seguridad.respaldo_funciones;
    drop schema lidomare_seguridad;
  end if;

  raise notice 'get_acwr(%) restaurada tal como estaba.', tipos;
end
$$;

commit;
