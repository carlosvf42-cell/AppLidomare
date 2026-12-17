begin;
create table lidomare_mcp.importaciones (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  conexion_id uuid not null references lidomare_mcp.conexiones(id) on delete cascade,
  resumen jsonb check (octet_length(resumen::text) < 32768),
  expira_en timestamptz not null default (now()+interval '15 minutes'),
  huella bytea not null check (octet_length(huella)=32),
  sesion_id uuid
);
alter table lidomare_mcp.importaciones enable row level security;
revoke all on lidomare_mcp.importaciones from public, anon, authenticated;
grant select,insert,update,delete on lidomare_mcp.importaciones to service_role;
create index on lidomare_mcp.importaciones (user_id, expira_en);
create index mcp_un_entreno_por_contenido on lidomare_mcp.importaciones (user_id, huella) where sesion_id is not null;

create function lidomare_mcp.normaliza_ejercicio(v text)
returns text language sql immutable strict set search_path='' as $$
 select regexp_replace(translate(lower(btrim(v)), 'áéíóúü', 'aeiouu'), '[[:space:]]+', ' ', 'g')
$$;
revoke all on function lidomare_mcp.normaliza_ejercicio(text) from public,anon,authenticated;
grant execute on function lidomare_mcp.normaliza_ejercicio(text) to service_role;

create function public.mcp_importacion_preparar(p_access_hash text, p_entreno jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare ident jsonb; sid uuid; e jsonb; s jsonb; n text; matches uuid[]; nombres text[]; pasos jsonb := '[]'; items jsonb; ids uuid[] := '{}'; inicio date; dur numeric; huella bytea; cant integer := 0;
begin
 ident := public.mcp_token_validar(p_access_hash);
 if ident is null or not ('entrenos:importar' = any(string_to_array(ident->>'scope',' '))) then return null; end if;
 if jsonb_typeof(p_entreno) is distinct from 'object' or octet_length(p_entreno::text) > 25000 or (p_entreno - array['fecha','duracion_minutos','ejercicios']) <> '{}'::jsonb then raise exception 'Formato no válido'; end if;
 inicio := (p_entreno->>'fecha')::date;
 if inicio is null or inicio < date '2000-01-01' or inicio > (now() at time zone 'Europe/Madrid')::date then raise exception 'Fecha no válida'; end if;
 dur := (p_entreno->>'duracion_minutos')::numeric;
 if dur is not null and (dur <> trunc(dur) or dur not between 1 and 600) then raise exception 'Duración no válida'; end if;
 if jsonb_typeof(p_entreno->'ejercicios') is distinct from 'array' or jsonb_array_length(p_entreno->'ejercicios') not between 1 and 30 then raise exception 'Ejercicios no válidos'; end if;
 for e in select value from jsonb_array_elements(p_entreno->'ejercicios') loop
   if jsonb_typeof(e) is distinct from 'object' or (e - array['nombre','series']) <> '{}'::jsonb then raise exception 'Ejercicio no válido'; end if;
   n := lidomare_mcp.normaliza_ejercicio(e->>'nombre');
   if n is null or char_length(n) not between 1 and 100 then raise exception 'Nombre no válido'; end if;
   select array_agg(id), array_agg(nombre) into matches,nombres from public.ejercicios where lidomare_mcp.normaliza_ejercicio(nombre)=n;
   if coalesce(cardinality(matches),0) <> 1 then raise exception using message='Ejercicio no encontrado o ambiguo: ' || n; end if;
   if matches[1]=any(ids) then raise exception 'Ejercicio repetido'; end if;
   ids:=array_append(ids,matches[1]);
   if jsonb_typeof(e->'series') is distinct from 'array' or jsonb_array_length(e->'series') not between 1 and 20 then raise exception 'Series no válidas'; end if;
   items:='[]';
   for s in select value from jsonb_array_elements(e->'series') loop
     if jsonb_typeof(s) is distinct from 'object' or (s - array['repeticiones','peso']) <> '{}'::jsonb
       or jsonb_typeof(s->'repeticiones') is distinct from 'number'
       or (s->>'repeticiones')::numeric not between 1 and 500
       or trunc((s->>'repeticiones')::numeric) <> (s->>'repeticiones')::numeric
       or coalesce(jsonb_typeof(s->'peso'),'null') not in ('null','number')
       or (s->>'peso')::numeric not between 0 and 1000 then raise exception 'Serie no válida'; end if;
     items:=items || jsonb_build_array(jsonb_build_object('repeticiones',(s->>'repeticiones')::int,'peso',trim_scale((s->>'peso')::numeric)));
     cant:=cant+1;
   end loop;
   pasos:=pasos || jsonb_build_array(jsonb_build_object('id',matches[1],'nombre',nombres[1],'series',items));
 end loop;
 if cant>150 then raise exception 'Máximo 150 series'; end if;
 select jsonb_agg(x order by x->>'id') into pasos from jsonb_array_elements(pasos) x;
 huella:=sha256(convert_to(jsonb_build_object('fecha',inicio,'series',(select jsonb_agg(x-'nombre') from jsonb_array_elements(pasos) x))::text,'UTF8'));
 p_entreno:=jsonb_build_object('fecha',inicio,'duracion_minutos',dur::int,'ejercicios',pasos);
 perform pg_advisory_xact_lock(hashtextextended('lidomare-import:' || (ident->>'user_id'),0));
 delete from lidomare_mcp.importaciones p where p.user_id=(ident->>'user_id')::uuid and p.sesion_id is null and p.expira_en<=now();
 if (select count(*) from lidomare_mcp.importaciones p where p.user_id=(ident->>'user_id')::uuid and p.sesion_id is null) >= 20 then raise exception 'Ya hay 20 revisiones pendientes. Espera a que caduquen.'; end if;
 insert into lidomare_mcp.importaciones (user_id,conexion_id,resumen,huella) values ((ident->>'user_id')::uuid,(ident->>'conexion_id')::uuid,p_entreno,huella) returning id into sid;
 return jsonb_build_object('id',sid,'entreno',p_entreno,'caduca_en_minutos',15);
end $$;

create function public.mcp_importacion_usuario(p_user_id uuid, p_id uuid, p_confirmar boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r lidomare_mcp.importaciones%rowtype; i uuid; e jsonb; s record;
begin
 if not lidomare_mcp.acceso_vigente(p_user_id) then return null; end if;
 perform pg_advisory_xact_lock(hashtextextended('lidomare-import:' || p_user_id::text,0));
 select p.* into r from lidomare_mcp.importaciones p join lidomare_mcp.conexiones c on c.id=p.conexion_id and c.user_id=p.user_id
   where p.id=p_id and p.user_id=p_user_id and p.expira_en>now() and c.revocado_en is null and 'entrenos:importar'=any(string_to_array(c.scope,' ')) for update of p;
 if not found then return null; end if;
 if not p_confirmar then return jsonb_build_object('entreno',r.resumen,'sesion_id',r.sesion_id); end if;
 if r.sesion_id is not null then return jsonb_build_object('sesion_id',r.sesion_id,'ya_importado',true); end if;
 select p.sesion_id into i from lidomare_mcp.importaciones p where p.user_id=p_user_id and p.huella=r.huella and p.sesion_id is not null limit 1;
 if found then
   update lidomare_mcp.importaciones set sesion_id=i,resumen=null where id=p_id;
   return jsonb_build_object('sesion_id',i,'ya_importado',true);
 end if;
 -- Una sesión ya guardada por el propio titular en esa fecha puede ser el mismo entreno.
 -- La coincidencia exige todas las series completadas con los mismos valores, no solo el nombre o la fecha.
 select ses.id into i from public.sesiones ses
 cross join lateral (
   select jsonb_agg(jsonb_build_object('id',g.ejercicio_catalogo_id,'series',g.series) order by g.ejercicio_catalogo_id::text) as contenido
   from (
     select sr.ejercicio_catalogo_id,
       jsonb_agg(jsonb_build_object('repeticiones',sr.repeticiones,'peso',trim_scale(sr.peso::numeric)) order by sr.numero_serie) as series
     from public.series_realizadas sr
     where sr.sesion_id=ses.id and sr.completada is true
     group by sr.ejercicio_catalogo_id
   ) g
 ) existentes
 where ses.user_id=p_user_id and ses.fecha=(r.resumen->>'fecha')::date and ses.completada is true and ses.origen='usuario'
   and existentes.contenido=(select jsonb_agg(x-'nombre') from jsonb_array_elements(r.resumen->'ejercicios') x)
 limit 1;
 if found then
   update lidomare_mcp.importaciones set sesion_id=i,resumen=null where id=p_id;
   return jsonb_build_object('sesion_id',i,'ya_importado',true);
 end if;
 insert into public.sesiones (user_id, fecha, duracion_minutos, completada, origen, tipo_resumen)
 values (p_user_id,(r.resumen->>'fecha')::date,(r.resumen->>'duracion_minutos')::int,true,'usuario','fuerza') returning id into i;
 for e in select value from jsonb_array_elements(r.resumen->'ejercicios') loop
   for s in select value,ordinality from jsonb_array_elements(e->'series') with ordinality loop
     insert into public.series_realizadas (sesion_id, ejercicio_catalogo_id, numero_serie, repeticiones, peso, completada)
     values(i,(e->>'id')::uuid,s.ordinality::int,(s.value->>'repeticiones')::int,(s.value->>'peso')::numeric,true);
   end loop;
 end loop;
 update lidomare_mcp.importaciones set sesion_id=i,resumen=null where id=p_id;
 return jsonb_build_object('sesion_id',i,'ya_importado',false);
end $$;

revoke all on function public.mcp_importacion_preparar(text,jsonb), public.mcp_importacion_usuario(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.mcp_importacion_preparar(text,jsonb), public.mcp_importacion_usuario(uuid,uuid,boolean) to service_role;
commit;
