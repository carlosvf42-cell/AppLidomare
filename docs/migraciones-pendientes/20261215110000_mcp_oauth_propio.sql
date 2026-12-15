-- MCP de Lidomare: autorización OAuth 2.1 PROPIA de la app (solo lectura).
-- NO APLICADA. Procedimiento: docs/mcp.md («Activación del piloto»).
--
-- Qué hace
-- --------
-- * Crea el esquema PRIVADO lidomare_mcp (PostgREST no lo expone: no es
--   accesible desde la API REST de Supabase con ninguna clave de cliente).
-- * Tablas: accesos (quién puede conectar un asistente y hasta cuándo),
--   clientes (asistentes registrados), codigos (de autorización, un solo
--   uso), conexiones (una por asistente autorizado) y tokens (solo su
--   hash SHA-256: nunca se guarda un token en claro).
-- * Funciones public.mcp_* que ejecuta SOLO service_role (el servidor de la
--   app). Son SECURITY INVOKER: no elevan privilegios. anon y authenticated
--   no pueden ejecutarlas.
--
-- Qué NO hace
-- -----------
-- * No toca tablas ni datos existentes, ni usuarios, ni claves JWT, ni la
--   configuración de Auth (no activa el servidor OAuth de Supabase).
-- * No da acceso a nadie: sin filas en lidomare_mcp.accesos nadie puede
--   conectar un asistente.
--
-- Los tokens del MCP son cadenas opacas (lmat_…, lmrt_…), no JWT: Supabase
-- (PostgREST, Auth, Storage) los rechaza siempre, y las rutas de la app
-- también (requireUser).

begin;

create schema if not exists lidomare_mcp;
revoke all on schema lidomare_mcp from public, anon, authenticated;
grant usage on schema lidomare_mcp to service_role;

create table lidomare_mcp.accesos (
  user_id uuid primary key references auth.users (id) on delete cascade,
  habilitado boolean not null default false,
  expira_en timestamptz not null,
  revocado_en timestamptz,
  nota text check (nota is null or char_length(nota) <= 500),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);

create table lidomare_mcp.clientes (
  client_id text primary key check (char_length(client_id) between 1 and 500),
  tipo text not null check (tipo in ('dcr', 'cimd')),
  nombre text not null check (char_length(nombre) between 1 and 200),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);

create table lidomare_mcp.conexiones (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null references lidomare_mcp.clientes (client_id) on delete cascade,
  scope text not null,
  resource text not null,
  creado_en timestamptz not null default now(),
  ultimo_uso timestamptz,
  revocado_en timestamptz,
  motivo_revocacion text
);
create index conexiones_user_idx on lidomare_mcp.conexiones (user_id);

create table lidomare_mcp.codigos (
  code_hash text primary key check (char_length(code_hash) = 64),
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null references lidomare_mcp.clientes (client_id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  scope text not null,
  resource text not null,
  expira_en timestamptz not null,
  usado_en timestamptz,
  conexion_id uuid references lidomare_mcp.conexiones (id) on delete cascade,
  creado_en timestamptz not null default now()
);
create index codigos_expira_idx on lidomare_mcp.codigos (expira_en);

create table lidomare_mcp.tokens (
  token_hash text primary key check (char_length(token_hash) = 64),
  tipo text not null check (tipo in ('access', 'refresh')),
  conexion_id uuid not null references lidomare_mcp.conexiones (id) on delete cascade,
  expira_en timestamptz not null,
  usado_en timestamptz,
  revocado_en timestamptz,
  creado_en timestamptz not null default now()
);
create index tokens_conexion_idx on lidomare_mcp.tokens (conexion_id);

do $$
declare t text;
begin
  foreach t in array array['accesos', 'clientes', 'conexiones', 'codigos', 'tokens'] loop
    execute format('alter table lidomare_mcp.%I enable row level security', t);
    execute format('revoke all on lidomare_mcp.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on lidomare_mcp.%I to service_role', t);
  end loop;
end $$;

-- ── Utilidades internas ─────────────────────────────────────────────────────

create function lidomare_mcp.acceso_vigente(p_user_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from lidomare_mcp.accesos a
    where a.user_id = p_user_id and a.habilitado and a.revocado_en is null and a.expira_en > now()
  );
$$;

create function lidomare_mcp.revocar_conexiones(p_filtro_user uuid, p_conexion uuid, p_motivo text)
returns integer language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  with c as (
    update lidomare_mcp.conexiones
       set revocado_en = now(), motivo_revocacion = p_motivo
     where revocado_en is null
       and (p_filtro_user is null or user_id = p_filtro_user)
       and (p_conexion is null or id = p_conexion)
    returning id
  )
  select count(*) into n from c;
  update lidomare_mcp.tokens t set revocado_en = now()
   where t.revocado_en is null
     and t.conexion_id in (select id from lidomare_mcp.conexiones
                            where revocado_en is not null
                              and (p_filtro_user is null or user_id = p_filtro_user)
                              and (p_conexion is null or id = p_conexion));
  return n;
end $$;

-- ── Accesos (gestionados por el servidor tras comprobar el rol) ────────────

create function public.mcp_acceso_estado(p_user_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'existe', a.user_id is not null,
    'vigente', lidomare_mcp.acceso_vigente(p_user_id),
    'habilitado', coalesce(a.habilitado, false),
    'expira_en', a.expira_en,
    'revocado_en', a.revocado_en,
    'conexiones_activas', (select count(*) from lidomare_mcp.conexiones c where c.user_id = p_user_id and c.revocado_en is null)
  )
  from (select 1) x left join lidomare_mcp.accesos a on a.user_id = p_user_id;
$$;

create function public.mcp_acceso_habilitar(p_user_id uuid, p_dias integer, p_nota text default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  if p_dias is null or p_dias < 1 or p_dias > 365 then
    raise exception 'p_dias debe estar entre 1 y 365' using errcode = '22023';
  end if;
  insert into lidomare_mcp.accesos as a (user_id, habilitado, expira_en, revocado_en, nota)
  values (p_user_id, true, now() + make_interval(days => p_dias), null, p_nota)
  on conflict (user_id) do update
    set habilitado = true, expira_en = excluded.expira_en, revocado_en = null,
        nota = coalesce(excluded.nota, a.nota), actualizado_en = now();
  return public.mcp_acceso_estado(p_user_id);
end $$;

create function public.mcp_acceso_revocar(p_user_id uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  update lidomare_mcp.accesos
     set habilitado = false, revocado_en = now(), actualizado_en = now()
   where user_id = p_user_id;
  perform lidomare_mcp.revocar_conexiones(p_user_id, null, 'acceso revocado');
  return public.mcp_acceso_estado(p_user_id);
end $$;

-- ── Clientes OAuth ──────────────────────────────────────────────────────────

create function public.mcp_cliente_guardar(p_client_id text, p_tipo text, p_nombre text, p_redirect_uris text[])
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  -- Freno al registro masivo (DCR es anónimo por diseño de OAuth).
  if p_tipo = 'dcr' and (select count(*) from lidomare_mcp.clientes where tipo = 'dcr' and creado_en > now() - interval '1 hour') >= 200 then
    return jsonb_build_object('error', 'limite');
  end if;
  insert into lidomare_mcp.clientes as c (client_id, tipo, nombre, redirect_uris)
  values (p_client_id, p_tipo, p_nombre, p_redirect_uris)
  on conflict (client_id) do update
    set nombre = excluded.nombre, redirect_uris = excluded.redirect_uris, actualizado_en = now()
    where c.tipo = excluded.tipo;
  return (select jsonb_build_object('client_id', client_id, 'tipo', tipo, 'nombre', nombre, 'redirect_uris', to_jsonb(redirect_uris), 'actualizado_en', actualizado_en)
            from lidomare_mcp.clientes where client_id = p_client_id and tipo = p_tipo);
end $$;

create function public.mcp_cliente_leer(p_client_id text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('client_id', client_id, 'tipo', tipo, 'nombre', nombre, 'redirect_uris', to_jsonb(redirect_uris), 'actualizado_en', actualizado_en)
    from lidomare_mcp.clientes where client_id = p_client_id;
$$;

-- ── Código de autorización (tras el consentimiento del usuario) ───────────

create function public.mcp_codigo_crear(
  p_code_hash text, p_user_id uuid, p_client_id text, p_redirect_uri text,
  p_code_challenge text, p_scope text, p_resource text, p_ttl_segundos integer)
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  if not lidomare_mcp.acceso_vigente(p_user_id) then
    return jsonb_build_object('error', 'sin_acceso');
  end if;
  if not exists (select 1 from lidomare_mcp.clientes c where c.client_id = p_client_id and p_redirect_uri = any (c.redirect_uris)) then
    return jsonb_build_object('error', 'cliente');
  end if;
  insert into lidomare_mcp.codigos (code_hash, user_id, client_id, redirect_uri, code_challenge, scope, resource, expira_en)
  values (p_code_hash, p_user_id, p_client_id, p_redirect_uri, p_code_challenge, p_scope, p_resource,
          now() + make_interval(secs => least(greatest(p_ttl_segundos, 30), 600)));
  return jsonb_build_object('ok', true);
end $$;

-- Canje del código: un solo uso, PKCE S256, mismo cliente y redirect_uri.
-- Reutilizar un código revoca la conexión que creó (RFC 9700 §4.2.4).
create function public.mcp_codigo_canjear(
  p_code_hash text, p_client_id text, p_redirect_uri text, p_code_verifier text, p_resource text,
  p_access_hash text, p_refresh_hash text, p_access_ttl integer, p_refresh_ttl integer)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  c lidomare_mcp.codigos;
  calculado text;
  conexion uuid;
begin
  select * into c from lidomare_mcp.codigos where code_hash = p_code_hash for update;
  if not found then return jsonb_build_object('error', 'invalid_grant'); end if;
  if c.usado_en is not null then
    if c.conexion_id is not null then
      perform lidomare_mcp.revocar_conexiones(null, c.conexion_id, 'código reutilizado');
    end if;
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  update lidomare_mcp.codigos set usado_en = now() where code_hash = p_code_hash;
  if c.expira_en <= now() or c.client_id <> p_client_id or c.redirect_uri <> p_redirect_uri then
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  if p_resource is not null and p_resource <> c.resource then
    return jsonb_build_object('error', 'invalid_target');
  end if;
  calculado := rtrim(translate(encode(sha256(convert_to(coalesce(p_code_verifier, ''), 'UTF8')), 'base64'), '+/', '-_'), '=');
  if calculado <> c.code_challenge then
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  if not lidomare_mcp.acceso_vigente(c.user_id) then
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  insert into lidomare_mcp.conexiones (user_id, client_id, scope, resource)
  values (c.user_id, c.client_id, c.scope, c.resource) returning id into conexion;
  update lidomare_mcp.codigos set conexion_id = conexion where code_hash = p_code_hash;
  insert into lidomare_mcp.tokens (token_hash, tipo, conexion_id, expira_en) values
    (p_access_hash, 'access', conexion, now() + make_interval(secs => p_access_ttl)),
    (p_refresh_hash, 'refresh', conexion, now() + make_interval(secs => p_refresh_ttl));
  return jsonb_build_object('ok', true, 'conexion_id', conexion, 'scope', c.scope);
end $$;

-- Renovación con ROTACIÓN: el refresh token usado deja de valer. Si se
-- reutiliza pasado el margen de gracia, se revoca toda la conexión (posible
-- robo). Dentro del margen (reintentos de red) solo se rechaza.
create function public.mcp_token_refrescar(
  p_refresh_hash text, p_client_id text, p_access_hash text, p_refresh_hash_nuevo text,
  p_access_ttl integer, p_refresh_ttl integer, p_gracia_segundos integer default 120)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  t lidomare_mcp.tokens;
  cx lidomare_mcp.conexiones;
begin
  select * into t from lidomare_mcp.tokens where token_hash = p_refresh_hash and tipo = 'refresh' for update;
  if not found then return jsonb_build_object('error', 'invalid_grant'); end if;
  select * into cx from lidomare_mcp.conexiones where id = t.conexion_id for update;
  if cx.client_id <> p_client_id then return jsonb_build_object('error', 'invalid_grant'); end if;
  if t.usado_en is not null then
    if t.usado_en < now() - make_interval(secs => p_gracia_segundos) then
      perform lidomare_mcp.revocar_conexiones(null, cx.id, 'refresh token reutilizado');
    end if;
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  if t.revocado_en is not null or t.expira_en <= now() or cx.revocado_en is not null
     or not lidomare_mcp.acceso_vigente(cx.user_id) then
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  update lidomare_mcp.tokens set usado_en = now() where token_hash = p_refresh_hash;
  insert into lidomare_mcp.tokens (token_hash, tipo, conexion_id, expira_en) values
    (p_access_hash, 'access', cx.id, now() + make_interval(secs => p_access_ttl)),
    (p_refresh_hash_nuevo, 'refresh', cx.id, now() + make_interval(secs => p_refresh_ttl));
  return jsonb_build_object('ok', true, 'conexion_id', cx.id, 'scope', cx.scope);
end $$;

-- Validación en CADA petición al MCP: token de acceso vigente, conexión no
-- revocada y acceso del usuario habilitado y no caducado.
create function public.mcp_token_validar(p_access_hash text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare r record;
begin
  select cx.id, cx.user_id, cx.client_id, cx.scope, cx.resource, cx.ultimo_uso into r
    from lidomare_mcp.tokens t
    join lidomare_mcp.conexiones cx on cx.id = t.conexion_id
   where t.token_hash = p_access_hash and t.tipo = 'access'
     and t.revocado_en is null and t.expira_en > now()
     and cx.revocado_en is null
     and lidomare_mcp.acceso_vigente(cx.user_id);
  if not found then return null; end if;
  if r.ultimo_uso is null or r.ultimo_uso < now() - interval '5 minutes' then
    update lidomare_mcp.conexiones set ultimo_uso = now() where id = r.id;
  end if;
  return jsonb_build_object('user_id', r.user_id, 'client_id', r.client_id, 'conexion_id', r.id, 'scope', r.scope, 'resource', r.resource);
end $$;

-- RFC 7009: revocar un token (de acceso o de renovación) revoca su conexión.
-- Solo si el token pertenece al cliente que lo pide.
create function public.mcp_token_revocar(p_hash text, p_client_id text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare cx uuid;
begin
  select t.conexion_id into cx
    from lidomare_mcp.tokens t join lidomare_mcp.conexiones c on c.id = t.conexion_id
   where t.token_hash = p_hash and (p_client_id is null or c.client_id = p_client_id);
  if cx is not null then perform lidomare_mcp.revocar_conexiones(null, cx, 'revocado por el asistente'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- ── Conexiones del PROPIO usuario (perfil → Conectar con IA) ───────────────

create function public.mcp_conexiones_listar(p_user_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', cx.id, 'client_id', cx.client_id, 'nombre', cl.nombre, 'tipo', cl.tipo,
           'creado_en', cx.creado_en, 'ultimo_uso', cx.ultimo_uso) order by cx.creado_en desc), '[]'::jsonb)
    from lidomare_mcp.conexiones cx join lidomare_mcp.clientes cl on cl.client_id = cx.client_id
   where cx.user_id = p_user_id and cx.revocado_en is null;
$$;

-- p_conexion_id null = todas las del usuario. Nunca toca conexiones ajenas.
create function public.mcp_conexion_revocar(p_user_id uuid, p_conexion_id uuid default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  if p_user_id is null then raise exception 'p_user_id requerido' using errcode = '22023'; end if;
  return jsonb_build_object('revocadas', lidomare_mcp.revocar_conexiones(p_user_id, p_conexion_id, 'revocado por el usuario'));
end $$;

-- Limpieza: códigos y tokens caducados hace más de un día.
create function public.mcp_limpiar()
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare a integer; b integer;
begin
  delete from lidomare_mcp.codigos where expira_en < now() - interval '1 day';
  get diagnostics a = row_count;
  delete from lidomare_mcp.tokens where expira_en < now() - interval '1 day';
  get diagnostics b = row_count;
  return jsonb_build_object('codigos', a, 'tokens', b);
end $$;

-- ── Permisos: SOLO service_role ────────────────────────────────────────────
-- Supabase concede por defecto EXECUTE en public a anon y authenticated:
-- se retira explícitamente.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as firma
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where (n.nspname = 'public' and p.proname like 'mcp\_%') or n.nspname = 'lidomare_mcp'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.firma);
    execute format('grant execute on function %s to service_role', f.firma);
  end loop;
end $$;

comment on schema lidomare_mcp is 'MCP de Lidomare (solo lectura). Privado: solo service_role. Ver docs/mcp.md.';

commit;
