-- MCP privado de solo lectura (desactivado por defecto).
-- NO APLICADA. Revisar y aplicar primero en un proyecto de staging.
-- Ver docs/mcp.md.
--
-- Modelo de seguridad
-- --------------------
-- * Los tokens del servidor OAuth 2.1 de Supabase son JWT normales
--   (role=authenticated) con un claim extra `client_id`. Quien tenga el token
--   (p. ej. el cliente MCP) podría usarlo DIRECTAMENTE contra la API REST de
--   Supabase, así que la contención está en la base de datos, no solo en
--   nuestro servidor MCP:
--     1. Políticas RESTRICTIVAS en todas las tablas de `public`: un token con
--        `client_id` no puede escribir nada ni leer ninguna tabla directamente.
--     2. Solo puede leer a través de las funciones mcp_mis_* (SECURITY
--        INVOKER: se aplica la RLS normal del usuario) que activan una
--        variable de sesión `lidomare.mcp_read` mediante la cláusula SET de la
--        función. Esa variable no se puede fijar desde la API REST.
--     3. Cada función exige además mcp_access_ok(): el usuario tiene una fila
--        en mcp_access habilitada, no revocada, no caducada, con el scope
--        training:read y el `client_id` del token en su lista.
-- * Los tokens de sesión normales de la app no llevan `client_id`: las
--   políticas restrictivas no les afectan.
-- * No se exponen comentarios de sesión, notas del entrenador ni datos de
--   salud. No hay ninguna función de escritura.

begin;

-- 1. Accesos MCP por usuario (sin filas: nadie tiene acceso hasta insertarlas)
create table if not exists public.mcp_access (
  user_id uuid primary key references auth.users (id) on delete cascade,
  enabled boolean not null default false,
  scopes text[] not null default array['training:read'],
  allowed_client_ids text[] not null default array[]::text[],
  expires_at timestamptz,
  revoked_at timestamptz,
  nota text check (nota is null or char_length(nota) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.mcp_access is
  'Acceso MCP de solo lectura por usuario. Gestionado solo por administradores (SQL/service role). Revocar: update ... set revoked_at = now().';

alter table public.mcp_access enable row level security;
revoke all on public.mcp_access from anon, authenticated;
grant all on public.mcp_access to service_role;

-- 2. Comprobación de acceso (SECURITY DEFINER: lee mcp_access sin exponerla)
create or replace function public.mcp_access_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.mcp_access a
    where a.user_id = (select auth.uid())
      and a.enabled
      and a.revoked_at is null
      and (a.expires_at is null or a.expires_at > now())
      and 'training:read' = any (a.scopes)
      and coalesce((select auth.jwt()) ->> 'client_id', '') <> ''
      and ((select auth.jwt()) ->> 'client_id') = any (a.allowed_client_ids)
  );
$$;
revoke all on function public.mcp_access_ok() from public, anon;
grant execute on function public.mcp_access_ok() to authenticated;

-- Para la pantalla de consentimiento (sesión normal, sin client_id):
-- ¿este usuario tiene acceso habilitado para ese cliente OAuth?
create or replace function public.mcp_access_allowed(p_client_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.mcp_access a
    where a.user_id = (select auth.uid())
      and a.enabled
      and a.revoked_at is null
      and (a.expires_at is null or a.expires_at > now())
      and 'training:read' = any (a.scopes)
      and p_client_id = any (a.allowed_client_ids)
  );
$$;
revoke all on function public.mcp_access_allowed(text) from public, anon;
grant execute on function public.mcp_access_allowed(text) to authenticated;

-- 3. Lecturas permitidas (SECURITY INVOKER: RLS del propio usuario)
create or replace function public.mcp_mis_sesiones(p_desde date default null, p_hasta date default null)
returns table (
  id uuid,
  fecha text,
  duracion_minutos integer,
  rpe integer,
  origen text,
  nombre text
)
language sql
stable
security invoker
set search_path = ''
set lidomare.mcp_read to 'on'
as $$
  select s.id,
         to_char(s.fecha::date, 'YYYY-MM-DD'),
         s.duracion_minutos::integer,
         s.rpe::integer,
         s.origen::text,
         e.nombre::text
  from public.sesiones s
  left join public.entrenos_antifragil e on e.id = s.entreno_id
  where public.mcp_access_ok()
    and s.user_id = (select auth.uid())
    and s.completada
    and (p_desde is null or s.fecha::date >= p_desde)
    and (p_hasta is null or s.fecha::date <= p_hasta)
  order by s.fecha, s.id;
$$;

create or replace function public.mcp_mis_series(p_desde date default null, p_hasta date default null)
returns table (
  sesion_id uuid,
  fecha text,
  ejercicio_id uuid,
  ejercicio_nombre text,
  grupo_muscular text,
  numero_serie integer,
  peso double precision,
  repeticiones integer
)
language sql
stable
security invoker
set search_path = ''
set lidomare.mcp_read to 'on'
as $$
  select r.sesion_id,
         to_char(s.fecha::date, 'YYYY-MM-DD'),
         r.ejercicio_catalogo_id,
         ej.nombre::text,
         ej.grupo_muscular::text,
         r.numero_serie::integer,
         r.peso::double precision,
         r.repeticiones::integer
  from public.series_realizadas r
  join public.sesiones s on s.id = r.sesion_id
  left join public.ejercicios ej on ej.id = r.ejercicio_catalogo_id
  where public.mcp_access_ok()
    and s.user_id = (select auth.uid())
    and s.completada
    and r.completada
    and (p_desde is null or s.fecha::date >= p_desde)
    and (p_hasta is null or s.fecha::date <= p_hasta)
  order by s.fecha, r.sesion_id, r.numero_serie;
$$;

revoke all on function public.mcp_mis_sesiones(date, date) from public, anon;
revoke all on function public.mcp_mis_series(date, date) from public, anon;
grant execute on function public.mcp_mis_sesiones(date, date) to authenticated;
grant execute on function public.mcp_mis_series(date, date) to authenticated;

-- 4. Contención de tokens OAuth en TODAS las tablas de public.
--    Reaplicable: select public.mcp_apply_guards(); tras crear tablas nuevas.
create or replace function public.mcp_apply_guards()
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  t record;
  sin_rls text[] := array[]::text[];
  vistas text[] := array[]::text[];
  definer text[] := array[]::text[];
  no_oauth constant text := 'coalesce((select auth.jwt()) ->> ''client_id'', '''') = ''''';
begin
  for t in
    select c.relname, c.relrowsecurity
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    if not t.relrowsecurity then
      -- No se activa RLS aquí (podría romper la app): se informa.
      sin_rls := sin_rls || t.relname::text;
    end if;
    execute format('drop policy if exists mcp_oauth_no_select on public.%I', t.relname);
    execute format('drop policy if exists mcp_oauth_no_insert on public.%I', t.relname);
    execute format('drop policy if exists mcp_oauth_no_update on public.%I', t.relname);
    execute format('drop policy if exists mcp_oauth_no_delete on public.%I', t.relname);
    execute format(
      'create policy mcp_oauth_no_select on public.%I as restrictive for select to authenticated using (%s or current_setting(''lidomare.mcp_read'', true) = ''on'')',
      t.relname, no_oauth);
    execute format('create policy mcp_oauth_no_insert on public.%I as restrictive for insert to authenticated with check (%s)', t.relname, no_oauth);
    execute format('create policy mcp_oauth_no_update on public.%I as restrictive for update to authenticated using (%s) with check (%s)', t.relname, no_oauth, no_oauth);
    execute format('create policy mcp_oauth_no_delete on public.%I as restrictive for delete to authenticated using (%s)', t.relname, no_oauth);
  end loop;
  -- Storage: los tokens OAuth no leen ni escriben archivos.
  if to_regclass('storage.objects') is not null then
    execute 'drop policy if exists mcp_oauth_no_storage on storage.objects';
    execute format('create policy mcp_oauth_no_storage on storage.objects as restrictive for all to authenticated using (%s) with check (%s)', no_oauth, no_oauth);
  end if;

  -- Lo que las políticas NO contienen: se informa para revisarlo.
  select coalesce(array_agg(c.relname::text order by c.relname), array[]::text[]) into vistas
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('v', 'm')
    and not coalesce(c.reloptions @> array['security_invoker=true'] or c.reloptions @> array['security_invoker=on'], false);

  select coalesce(array_agg(p.oid::regprocedure::text order by p.proname), array[]::text[]) into definer
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and p.proname not in ('mcp_access_ok', 'mcp_access_allowed')
    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'));

  if cardinality(sin_rls) > 0 then
    raise warning 'Tablas de public SIN RLS (las políticas no contienen los tokens OAuth en ellas): %', sin_rls;
  end if;
  if cardinality(vistas) > 0 then
    raise warning 'Vistas de public sin security_invoker (se leen con permisos del propietario): %', vistas;
  end if;
  if cardinality(definer) > 0 then
    raise warning 'Funciones SECURITY DEFINER ejecutables por usuarios (revisar que filtren por auth.uid()): %', definer;
  end if;
  return jsonb_build_object('tablas_sin_rls', sin_rls, 'vistas_sin_invoker', vistas, 'funciones_definer', definer);
end;
$$;
revoke all on function public.mcp_apply_guards() from public, anon, authenticated;

select public.mcp_apply_guards();

-- 5. Segunda barrera en la API: PostgREST ejecuta esta función antes de
--    CADA petición (tablas, vistas, RPC, GraphQL). Un token OAuth solo puede
--    llamar a las tres funciones MCP; todo lo demás → 403. Cubre lo que las
--    políticas no cubren (vistas, funciones SECURITY DEFINER como get_acwr).
create or replace function public.mcp_pre_request()
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  cid text := coalesce((select auth.jwt()) ->> 'client_id', '');
  ruta text := coalesce(current_setting('request.path', true), '');
begin
  if cid = '' then
    return; -- sesiones normales de la app: sin cambios
  end if;
  if ruta in ('/rpc/mcp_access_ok', '/rpc/mcp_mis_sesiones', '/rpc/mcp_mis_series') then
    return;
  end if;
  raise sqlstate 'PGRST' using
    message = json_build_object('code', 'MCP_SOLO_LECTURA', 'message', 'Este token solo puede usar las funciones MCP de lectura')::text,
    detail = json_build_object('status', 403, 'headers', json_build_object())::text;
end;
$$;
grant execute on function public.mcp_pre_request() to anon, authenticated;

-- Activación de la barrera: solo si no hay otra función de pre-request
-- configurada (si la hay, se aborta para combinarlas a mano).
do $$
declare
  actual text;
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticator') then
    raise warning 'No existe el rol authenticator: configura pgrst.db_pre_request a mano';
    return;
  end if;
  select substr(c, length('pgrst.db_pre_request=') + 1) into actual
  from pg_catalog.pg_roles r, unnest(coalesce(r.rolconfig, array[]::text[])) c
  where r.rolname = 'authenticator' and c like 'pgrst.db_pre_request=%';
  if actual is not null and actual <> 'public.mcp_pre_request' then
    raise exception 'authenticator ya usa pgrst.db_pre_request=%: combinar a mano antes de aplicar', actual;
  end if;
  alter role authenticator set pgrst.db_pre_request = 'public.mcp_pre_request';
end;
$$;
notify pgrst, 'reload config';

commit;
