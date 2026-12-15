# Corrección de permisos de `get_acwr`

**Problema.** `public.get_acwr(p_user_id uuid, …)` recibe el id de una persona y, según la auditoría de Machaca, no lo compara con la sesión. Si es `SECURITY DEFINER` (salta la RLS), cualquier usuario con sesión podría pedir la carga de otra persona con una llamada a `/rest/v1/rpc/get_acwr`.

**Corrección** (`docs/migraciones-pendientes/20261215100000_get_acwr_solo_propio.sql`):

- Mueve la función original, sin tocar su código, a un esquema privado: `lidomare_seguridad.get_acwr_original`. Los clientes no tienen acceso a ese esquema.
- Deja en su lugar `public.get_acwr`, una envoltura con la misma firma, los mismos valores por defecto y el mismo tipo de resultado. La envoltura:
  1. rechaza la llamada con el error `42501 No autorizado` si `p_user_id` no es el usuario de la sesión. Hay una excepción: el `service_role` del servidor.
  2. si el id es el propio, llama a la original y devuelve exactamente su resultado.
- Retira el permiso de ejecución a `anon`.
- Fija `search_path`, que evita que se suplanten tablas o funciones.
- Guarda una copia de la definición, el propietario y los permisos originales en `lidomare_seguridad.respaldo_funciones`. La reversión la usa para dejarlo todo exactamente como estaba.
- Es una sola transacción: si algo no cuadra, aborta sin cambiar nada. Aborta si ya está aplicada, si hay varias `get_acwr`, si no existe o si no tiene `p_user_id uuid`.

**Impacto en la app: ninguno.** La app solo llama a `get_acwr` con el propio id: `components/health/WorkloadChart.tsx` la usa en Inicio y en Progreso. No hay más llamadas RPC en el código.

**No toca** tablas, datos, usuarios, claves JWT ni la configuración de autenticación.

## Pruebas (sin datos reales)

`tests/seguridad/getAcwr.test.ts` aplica la migración y su reversión en Postgres (PGlite) con usuarios ficticios. Cubre cuatro variantes de la función: definer que devuelve número, definer con JSON y valores por defecto, definer que devuelve tabla, e invoker. Para cada una comprueba:

- Antes de la corrección, un id ajeno lee datos de otra persona: el riesgo se reproduce.
- Después:
  - el propio usuario obtiene exactamente el mismo resultado;
  - un id ajeno recibe el error `42501`;
  - `anon` no tiene permiso;
  - la original no es accesible;
  - `service_role` sigue funcionando.
- La reversión deja la definición, los permisos efectivos y `search_path` idénticos al original.
- Las salvaguardas funcionan: aplicarla dos veces, firma inesperada, sobrecargas, función ausente, reversión sin migración.

Se comprobó que las pruebas detectan un fallo: al quitar el `raise` de la envoltura, fallan 4 pruebas.

`tests/seguridad/auditoria.test.ts` comprueba tres cosas de la auditoría:

- detecta los tipos de riesgo;
- marca `get_acwr` como corregida tras la migración;
- no modifica nada ni devuelve filas de usuarios.

## Procedimiento (proyecto «LidoMare App», SQL Editor)

Lo hace una persona con acceso de propietario al proyecto: Machaca o Carlos. Tiempo estimado: 10 minutos.

### 1. Copia de seguridad (obligatorio)

1. Abre Supabase → proyecto «LidoMare App» → **Database → Backups**.
   - Con **PITR** activado, anota la hora actual: se puede volver a ese instante.
   - Si no, comprueba que hay una **copia diaria de hoy o de ayer** con estado *Completed*.
   - En el plan Free no hay copias descargables. En ese caso, haz un volcado propio desde un equipo con la cadena de conexión (Settings → Database → Connection string):
     ```bash
     pg_dump "postgresql://postgres:[CONTRASEÑA]@db.[REF].supabase.co:5432/postgres" \
       --schema=public --schema=auth --no-owner -Fc -f lidomare-$(date +%Y%m%d-%H%M).dump
     ```
     No subas ese archivo a ningún sitio compartido: contiene datos de clientes.
2. Además, guarda la definición actual de la función. Esto sí puede compartirse, porque no contiene datos:
   ```sql
   select pg_get_functiondef(p.oid), p.proacl
   from pg_proc p where p.proname = 'get_acwr';
   ```

### 2. Auditoría (antes)

Ejecuta `docs/seguridad/auditoria.sql` completo y guarda el JSON como `auditoria-antes.json`. Solo lee la estructura: ninguna fila de clientes.

Revisa `hallazgos`:

- `get_acwr.firmas`: debe haber **una** sola firma. Si hay varias, para y avisa.
- `funciones_definer_expuestas`: si aparece **otra** función con `riesgo: "ALTO…"`, anótala. No se corrige aquí: tiene que revisarse aparte.
- `tablas_sin_rls`, `vistas_sin_security_invoker`, `politicas_abiertas_a_todos`, `buckets_publicos`: anota lo que aparezca. En `politicas_abiertas_a_todos` es normal ver catálogos como `ejercicios`.

### 3. Aplicar

Ejecuta `docs/migraciones-pendientes/20261215100000_get_acwr_solo_propio.sql` completo. Debe terminar sin errores.

Si aparece un error, **no se ha cambiado nada**, porque es una sola transacción. Copia el mensaje y avisa.

### 4. Verificar

En el SQL Editor:

```sql
-- Estado
select p.oid::regprocedure, p.prosecdef, p.proacl, p.proconfig
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where p.proname in ('get_acwr', 'get_acwr_original');
-- Debe haber dos filas: public.get_acwr y lidomare_seguridad.get_acwr_original.
-- En public.get_acwr, proacl NO debe incluir anon.

-- Simulación de un cliente con un id ajeno (los ids son ficticios: no lee datos de nadie)
begin;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;
select public.get_acwr('00000000-0000-4000-8000-000000000002');  -- debe dar ERROR 42501 No autorizado
rollback;
```

Si `get_acwr` tiene más parámetros obligatorios, añádelos en la llamada; el error de autorización salta antes de leer nada.

En la app, con tu propia cuenta:

1. Abre **Inicio** y **Progreso**: la gráfica de carga (ACWR) se ve igual que antes.
2. Entra como entrenador en la ficha de un cliente. La ficha no usa `get_acwr`, así que no cambia.

Por último, ejecuta otra vez `docs/seguridad/auditoria.sql` y guárdalo como `auditoria-despues.json`. Comprueba:

- `get_acwr.corregida` es `true`;
- `get_acwr` ya no aparece como `ALTO`.

### 5. Reversión (solo si algo falla)

Ejecuta `docs/migraciones-pendientes/20261215100000_get_acwr_solo_propio.reversion.sql`. La reversión:

- restaura la función original con su nombre, su esquema, su `search_path` y sus permisos exactos;
- borra la envoltura y la copia interna.

Es una sola transacción y aborta si no encuentra la copia.

Si la reversión también fallara, recrea la función con la definición que guardaste en el paso 1.2. Como último recurso, restaura la copia del paso 1.1.
