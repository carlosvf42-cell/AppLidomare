-- Auditoría de seguridad de Lidomare (SOLO LECTURA).
-- Pegar en Supabase → SQL Editor → Run. No modifica nada.
-- Solo lee el CATÁLOGO (estructura, políticas, permisos): ninguna fila de
-- usuarios ni de clientes. Devuelve un JSON; guárdalo y compártelo.
--
-- Sección "hallazgos": lo que conviene revisar, con su motivo. Una lista
-- vacía en una categoría significa que no se ha encontrado nada de ese tipo.
-- Sección "detalle": inventario completo para revisar a mano.

with
esquemas_api as (
  -- Esquemas que PostgREST expone por defecto en Supabase.
  select unnest(array['public', 'graphql_public', 'storage']) as nsp
),
tablas as (
  select n.nspname as esquema, c.relname as tabla, c.relrowsecurity as rls, c.relforcerowsecurity as rls_forzada,
         has_table_privilege('anon', c.oid, 'select') as anon_select,
         has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete') as anon_escritura,
         has_table_privilege('authenticated', c.oid, 'select') as auth_select,
         has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete') as auth_escritura,
         (select count(*) from pg_policies p where p.schemaname = n.nspname and p.tablename = c.relname) as n_politicas
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'storage') and c.relkind in ('r', 'p')
),
politicas as (
  select schemaname as esquema, tablename as tabla, policyname as politica, permissive, roles::text[] as roles, cmd,
         qual as usando, with_check
  from pg_policies where schemaname in ('public', 'storage')
),
funciones as (
  select n.nspname as esquema, p.oid::regprocedure::text as firma, p.prosecdef as security_definer,
         pg_get_userbyid(p.proowner) as propietario,
         (select array_agg(c) from unnest(p.proconfig) c where c like 'search_path=%') as search_path,
         has_function_privilege('anon', p.oid, 'execute') as anon_exec,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_exec,
         pg_get_function_arguments(p.oid) as argumentos,
         case when p.prosecdef then pg_get_functiondef(p.oid) end as definicion,
         case when p.prosecdef then pg_get_functiondef(p.oid) ~* 'auth\.uid\(\)' end as usa_auth_uid,
         pg_get_function_arguments(p.oid) ~* '(user_id|usuario|uid|cliente)' as recibe_id_persona
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'lidomare_seguridad') and p.prokind = 'f'
),
vistas as (
  select c.relname as vista, c.relkind::text as tipo, c.reloptions as opciones,
         coalesce(c.reloptions::text[] @> array['security_invoker=true'] or c.reloptions::text[] @> array['security_invoker=on'], false) as security_invoker,
         has_table_privilege('anon', c.oid, 'select') as anon_select,
         has_table_privilege('authenticated', c.oid, 'select') as auth_select
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('v', 'm')
),
buckets as (
  select id, public, file_size_limit, allowed_mime_types from storage.buckets
),
hallazgos as (
  select jsonb_build_object(
    'tablas_sin_rls',
      coalesce((select jsonb_agg(esquema || '.' || tabla order by tabla) from tablas
                where esquema = 'public' and not rls and (anon_select or auth_select or anon_escritura or auth_escritura)), '[]'),
    'anon_puede_escribir',
      coalesce((select jsonb_agg(jsonb_build_object('tabla', esquema || '.' || tabla, 'politicas', n_politicas)) from tablas
                where anon_escritura and esquema = 'public'
                  and exists (select 1 from politicas p where p.esquema = tablas.esquema and p.tabla = tablas.tabla
                              and ('anon' = any(p.roles) or 'public' = any(p.roles)) and p.cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL'))), '[]'),
    'politicas_abiertas_a_todos',
      -- USING (true) para anon/authenticated/public: cualquiera con sesión lee
      -- (o escribe) TODAS las filas. Correcto para catálogos (ejercicios…),
      -- nunca para datos personales.
      coalesce((select jsonb_agg(jsonb_build_object('tabla', esquema || '.' || tabla, 'politica', politica, 'cmd', cmd, 'roles', roles))
                from politicas
                where (coalesce(usando, '') in ('true', '(true)') or coalesce(with_check, '') in ('true', '(true)'))
                  and (roles && array['anon', 'authenticated', 'public'])), '[]'),
    'funciones_definer_expuestas',
      -- SECURITY DEFINER ejecutable por clientes: salta la RLS. Riesgo si
      -- recibe el id de una persona y no lo compara con auth.uid().
      coalesce((select jsonb_agg(jsonb_build_object('firma', firma, 'anon', anon_exec, 'authenticated', auth_exec,
                                                    'usa_auth_uid', usa_auth_uid, 'recibe_id_persona', recibe_id_persona,
                                                    'riesgo', case when recibe_id_persona and not usa_auth_uid then 'ALTO: recibe un id y no comprueba auth.uid()'
                                                                   when not usa_auth_uid then 'revisar' else 'bajo' end)
                                  order by firma)
                from funciones where esquema = 'public' and security_definer and (anon_exec or auth_exec)), '[]'),
    'funciones_definer_sin_search_path',
      coalesce((select jsonb_agg(firma order by firma) from funciones where esquema = 'public' and security_definer and search_path is null), '[]'),
    'vistas_sin_security_invoker',
      -- Se leen con permisos del propietario: ignoran la RLS de quien pregunta.
      coalesce((select jsonb_agg(vista order by vista) from vistas where not security_invoker and (anon_select or auth_select)), '[]'),
    'buckets_publicos',
      coalesce((select jsonb_agg(id order by id) from buckets where public), '[]'),
    'get_acwr',
      jsonb_build_object(
        'corregida', to_regclass('lidomare_seguridad.respaldo_funciones') is not null
                     and exists (select 1 from funciones where esquema = 'lidomare_seguridad' and firma like '%get_acwr_original%'),
        'firmas', (select jsonb_agg(jsonb_build_object('firma', firma, 'security_definer', security_definer, 'anon', anon_exec, 'authenticated', auth_exec, 'usa_auth_uid', usa_auth_uid))
                   from funciones where firma like '%get_acwr%'))
  ) as h
)
select jsonb_pretty(jsonb_build_object(
  'version_auditoria', '2026-12-15',
  'hallazgos', (select h from hallazgos),
  'detalle', jsonb_build_object(
    'tablas', (select jsonb_agg(to_jsonb(t) order by t.esquema, t.tabla) from tablas t),
    'politicas', (select jsonb_agg(to_jsonb(p) order by p.esquema, p.tabla, p.politica) from politicas p),
    'funciones', (select jsonb_agg(to_jsonb(f) - 'definicion' order by f.firma) from funciones f),
    'definiciones_security_definer', (select jsonb_object_agg(firma, definicion) from funciones where security_definer),
    'vistas', (select jsonb_agg(to_jsonb(v) order by v.vista) from vistas v),
    'buckets', (select jsonb_agg(to_jsonb(b) order by b.id) from buckets b),
    'authenticator_config', (select jsonb_agg(c) from pg_roles r, unnest(coalesce(r.rolconfig, array[]::text[])) c where r.rolname = 'authenticator'),
    'esquemas_expuestos_por_defecto', (select jsonb_agg(nsp) from esquemas_api)
  )
)) as auditoria;
