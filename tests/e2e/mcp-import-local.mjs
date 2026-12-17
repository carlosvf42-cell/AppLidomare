import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {createMcpDb,pgRpc} from "../helpers/pgMcp.mjs";
const owner="10000000-0010-4000-8000-000000000001", other="10000000-0010-4000-8000-000000000002";
const db=await createMcpDb([owner,other]);
try {
  await db.exec(`
   create table public.ejercicios(id uuid primary key default gen_random_uuid(), nombre text not null);
   create table public.sesiones(id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id), fecha date not null, duracion_minutos int, completada boolean not null, origen text not null check(origen in ('usuario','admin')), tipo_resumen text);
   create table public.series_realizadas(id uuid primary key default gen_random_uuid(), sesion_id uuid not null references public.sesiones(id), ejercicio_catalogo_id uuid not null references public.ejercicios(id), numero_serie int, repeticiones int, peso numeric, completada boolean);
   grant select,insert on public.ejercicios, public.sesiones, public.series_realizadas to service_role;
   insert into public.ejercicios(nombre) values ('Press Bánca');
   insert into lidomare_mcp.accesos(user_id,habilitado,expira_en)
     select id,true,now()+interval '30 days' from auth.users;
   insert into lidomare_mcp.clientes(client_id,tipo,nombre,redirect_uris)
     values('test','dcr','Test',array['https://example.test']);
   insert into lidomare_mcp.conexiones(user_id,client_id,scope,resource)
     values ('${owner}','test','entrenos:leer entrenos:importar','https://example.test/api/mcp'),
            ('${owner}','test','entrenos:leer','https://example.test/api/mcp');
   insert into lidomare_mcp.tokens(token_hash,tipo,conexion_id,expira_en)
     select case when scope='entrenos:leer' then repeat('b',64) else repeat('a',64) end,'access',id,now()+interval '1 hour' from lidomare_mcp.conexiones;
  `);
  await db.exec(readFileSync(new URL("../../docs/migraciones-pendientes/20261217110000_mcp_importar_entreno.sql",import.meta.url),"utf8"));
  const rpc=pgRpc(db);
  const payload={fecha:"2026-03-10",duracion_minutos:41,ejercicios:[{nombre:" press   banca ",series:[{repeticiones:8,peso:45},{repeticiones:7,peso:null}]}]};
  const p={p_access_hash:"a".repeat(64),p_entreno:payload};
  assert.equal(await rpc("mcp_importacion_preparar",{...p,p_access_hash:"b".repeat(64)}),null);
  await assert.rejects(pgRpc(db,"authenticated")("mcp_importacion_preparar",p));
  await assert.rejects(rpc("mcp_importacion_preparar",{...p,p_entreno:{...payload,user_id:other}}));
  await assert.rejects(rpc("mcp_importacion_preparar",{...p,p_entreno:{...payload,ejercicios:[{nombre:"No existe",series:[{repeticiones:1}]}]}}));
  const preview=await rpc("mcp_importacion_preparar",p);
  const duplicated=await rpc("mcp_importacion_preparar",p);
  assert.equal(preview.entreno.ejercicios[0].nombre,"Press Bánca");
  const confirm=(id,user=owner,commit=true)=>rpc("mcp_importacion_usuario",{p_user_id:user,p_id:id,p_confirmar:commit});
  assert.equal(await confirm(preview.id,other),null);
  await assert.rejects(pgRpc(db,"authenticated")("mcp_importacion_usuario",{p_user_id:owner,p_id:preview.id,p_confirmar:true}));
  assert.equal((await db.query("select * from public.sesiones")).rows.length,0);
  assert.equal((await confirm(preview.id,owner,false)).sesion_id,null);
  assert.equal((await db.query("select * from public.sesiones")).rows.length,0);
  await db.exec("alter table public.series_realizadas add constraint test_abort check (repeticiones <> 7)");
  await assert.rejects(confirm(preview.id));
  assert.equal((await db.query("select * from public.sesiones")).rows.length,0);
  await db.exec("alter table public.series_realizadas drop constraint test_abort");
  const saved=await confirm(preview.id); assert.equal(saved.ya_importado,false);
  assert.deepEqual(await confirm(duplicated.id),{sesion_id:saved.sesion_id,ya_importado:true});
  assert.deepEqual(await confirm(preview.id),{sesion_id:saved.sesion_id,ya_importado:true});
  assert.deepEqual(await confirm(duplicated.id),{sesion_id:saved.sesion_id,ya_importado:true});
  assert.deepEqual((await db.query("select id,user_id,duracion_minutos,completada from public.sesiones")).rows,[{id:saved.sesion_id,user_id:owner,duracion_minutos:41,completada:true}]);
  assert.deepEqual((await db.query("select numero_serie,repeticiones,peso::text from public.series_realizadas order by numero_serie")).rows,[{numero_serie:1,repeticiones:8,peso:"45"},{numero_serie:2,repeticiones:7,peso:null}]);
  const manual = (await db.query("insert into public.sesiones(user_id,fecha,duracion_minutos,completada,origen,tipo_resumen) values ($1,'2026-03-11',55,true,'usuario','fuerza') returning id",[owner])).rows[0].id;
  await db.query("insert into public.series_realizadas (sesion_id,ejercicio_catalogo_id,numero_serie,repeticiones,peso,completada) select $1,ejercicio_catalogo_id,numero_serie,repeticiones,peso,true from public.series_realizadas where sesion_id=$2",[manual,saved.sesion_id]);
  const existing = await rpc("mcp_importacion_preparar",{...p,p_entreno:{...payload,fecha:"2026-03-11"}});
  assert.deepEqual(await confirm(existing.id),{sesion_id:manual,ya_importado:true});
  assert.equal((await db.query("select * from public.sesiones")).rows.length,2);
  assert.equal((await db.query("select count(*)::int as n from lidomare_mcp.importaciones where sesion_id is not null and resumen is not null")).rows[0].n,0);
  await db.exec("update lidomare_mcp.conexiones set revocado_en=now() where scope like '%:importar%'");
  assert.equal(await confirm(preview.id),null);
  assert.equal(await rpc("mcp_importacion_preparar",p),null);
  assert.ok(await rpc("mcp_token_validar",{p_access_hash:"b".repeat(64)}));
  console.log("OK: sin permisos directos, aislamiento, solo lectura compatible, consentimiento, preview sin escritura, atomicidad, datos nulos, deduplicación y revocación.");
} finally { await db.close(); }
