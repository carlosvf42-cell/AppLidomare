-- Reversión de 20261215110000_mcp_oauth_propio.sql.
-- Borra SOLO lo que creó esa migración: el esquema lidomare_mcp (accesos,
-- asistentes, conexiones y tokens del MCP) y las funciones public.mcp_*.
-- No toca ninguna otra tabla ni dato de entrenamiento.
-- Efecto: todos los asistentes conectados dejan de funcionar al instante.

begin;

drop function if exists public.mcp_acceso_estado(uuid);
drop function if exists public.mcp_acceso_habilitar(uuid, integer, text);
drop function if exists public.mcp_acceso_revocar(uuid);
drop function if exists public.mcp_cliente_guardar(text, text, text, text[]);
drop function if exists public.mcp_cliente_leer(text);
drop function if exists public.mcp_codigo_crear(text, uuid, text, text, text, text, text, integer);
drop function if exists public.mcp_codigo_canjear(text, text, text, text, text, text, text, integer, integer);
drop function if exists public.mcp_token_refrescar(text, text, text, text, integer, integer, integer);
drop function if exists public.mcp_token_validar(text);
drop function if exists public.mcp_token_revocar(text, text);
drop function if exists public.mcp_conexiones_listar(uuid);
drop function if exists public.mcp_conexion_revocar(uuid, uuid);
drop function if exists public.mcp_limpiar();
drop schema if exists lidomare_mcp cascade;

commit;
