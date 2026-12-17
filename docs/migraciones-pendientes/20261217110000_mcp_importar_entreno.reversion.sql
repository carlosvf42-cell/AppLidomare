begin;
drop function if exists public.mcp_importacion_preparar(text,jsonb);
drop function if exists public.mcp_importacion_usuario(uuid,uuid,boolean);
drop function if exists lidomare_mcp.normaliza_ejercicio(text);
drop table if exists lidomare_mcp.importaciones;
commit;
