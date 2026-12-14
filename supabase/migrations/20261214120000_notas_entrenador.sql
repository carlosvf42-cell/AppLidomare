-- Lido Mare 2.0 · Notas privadas del entrenador por cliente.
-- NO APLICADA. Revisar y aplicar primero en un entorno de pruebas.
--
-- Modelo de acceso: RLS activado y SIN políticas → anon/authenticated no
-- pueden leer ni escribir (ni siquiera el propio cliente). Solo el servidor
-- con service_role, después de requireTrainerForClient(), accede a la tabla.
-- Nunca se expone al cliente ni al servidor MCP.

create table if not exists public.notas_entrenador (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references auth.users(id) on delete cascade,
  autor_id uuid references auth.users(id) on delete set null,
  texto text not null check (char_length(btrim(texto)) between 1 and 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists notas_entrenador_cliente_idx
  on public.notas_entrenador (cliente_id, created_at desc);

alter table public.notas_entrenador enable row level security;

revoke all on table public.notas_entrenador from anon, authenticated;
grant select, insert, update, delete on table public.notas_entrenador to service_role;

comment on table public.notas_entrenador is
  'Notas privadas del entrenador. Sin políticas RLS a propósito: solo service_role vía rutas de entrenador.';
