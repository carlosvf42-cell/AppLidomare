-- get_acwr(p_user_id): que nadie pueda leer la carga de OTRA persona.
-- NO APLICADA. Independiente del MCP: corrige un riesgo de la app actual.
--
-- La app la llama desde el navegador con el id del propio usuario
-- (components/health/WorkloadChart.tsx). Su definición no está en el repo.
-- Si es SECURITY DEFINER y no comprueba p_user_id = auth.uid(), cualquier
-- usuario con sesión puede pedir los datos de otro.
--
-- Arreglo sin tocar el cuerpo: pasarla a SECURITY INVOKER. Así se aplica la
-- RLS de quien llama: con su propio id obtiene lo mismo que antes; con un id
-- ajeno, nada. Antes de aplicar, ejecuta docs/mcp/auditoria-seguridad.sql y
-- confirma que el cuerpo solo lee tablas con RLS "filas propias" (sesiones…).
-- Copia de seguridad antes de aplicar.

begin;

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as firma, p.prosecdef
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'get_acwr'
  loop
    if f.prosecdef then
      execute format('alter function %s security invoker', f.firma);
      raise notice '% pasa a SECURITY INVOKER', f.firma;
    end if;
    execute format('revoke execute on function %s from public, anon', f.firma);
    execute format('grant execute on function %s to authenticated', f.firma);
  end loop;
end;
$$;

commit;
