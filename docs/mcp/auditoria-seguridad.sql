-- Auditoría de seguridad (SOLO LECTURA). Pegar en Supabase → SQL Editor.
-- No modifica nada. Devuelve un único JSON; guárdalo y compártelo para revisión.
-- No incluye filas de usuarios: solo estructura, políticas y permisos.

with
tablas as (
  select c.relname as tabla, c.relrowsecurity as rls, c.relforcerowsecurity as rls_forzada,
         has_table_privilege('anon', c.oid, 'select') as anon_select,
         has_table_privilege('anon', c.oid, 'insert,update,delete') as anon_escritura,
         has_table_privilege('authenticated', c.oid, 'select') as auth_select
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p')
),
politicas as (
  select tablename as tabla, policyname as politica, permissive, roles::text as roles, cmd,
         qual as usando, with_check
  from pg_policies where schemaname in ('public', 'storage')
),
funciones as (
  select p.oid::regprocedure::text as firma, p.prosecdef as security_definer,
         pg_get_userbyid(p.proowner) as propietario, p.proconfig as config,
         has_function_privilege('anon', p.oid, 'execute') as anon_exec,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_exec,
         case when p.prosecdef or p.proname = 'get_acwr' then pg_get_functiondef(p.oid) end as definicion
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f'
),
vistas as (
  select c.relname as vista, c.relkind::text as tipo, c.reloptions as opciones,
         has_table_privilege('anon', c.oid, 'select') as anon_select,
         has_table_privilege('authenticated', c.oid, 'select') as auth_select
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('v', 'm')
),
buckets as (
  select id, public from storage.buckets
),
sesiones_auth as (
  -- mcp_access_ok() (security definer, dueño = postgres) consulta auth.sessions
  -- para que desconectar un asistente surta efecto al instante.
  select to_regclass('auth.sessions') is not null as existe,
         case when to_regclass('auth.sessions') is not null
              then has_table_privilege('postgres', 'auth.sessions', 'select') end as postgres_puede_leer,
         (select jsonb_agg(column_name order by column_name) from information_schema.columns
           where table_schema = 'auth' and table_name = 'sessions' and column_name in ('id', 'user_id', 'not_after')) as columnas
),
edge_functions as (
  -- Pista: las Edge Functions que aceptan cualquier JWT de usuario también
  -- aceptarían un token de asistente (llevan client_id). Revisar a mano.
  select count(*) as total from pg_namespace where nspname = 'supabase_functions'
),
pre_request as (
  select c as ajuste from pg_roles r, unnest(coalesce(r.rolconfig, array[]::text[])) c
  where r.rolname = 'authenticator'
)
select jsonb_pretty(jsonb_build_object(
  'tablas', (select jsonb_agg(to_jsonb(t) order by t.tabla) from tablas t),
  'politicas', (select jsonb_agg(to_jsonb(p) order by p.tabla, p.politica) from politicas p),
  'funciones', (select jsonb_agg(to_jsonb(f) order by f.firma) from funciones f),
  'vistas', (select jsonb_agg(to_jsonb(v) order by v.vista) from vistas v),
  'buckets', (select jsonb_agg(to_jsonb(b)) from buckets b),
  'authenticator_config', (select jsonb_agg(ajuste) from pre_request),
  'auth_sessions', (select to_jsonb(s) from sesiones_auth s),
  'esquema_supabase_functions', (select total > 0 from edge_functions)
)) as auditoria;
