# Migraciones pendientes (NO aplicadas)

Están fuera de `supabase/migrations/` a propósito, para que ninguna integración las aplique sola al llegar a `main`.

## 20261214120000_notas_entrenador.sql

Crea la tabla de notas privadas del entrenador. Es opcional: sin ella la app funciona igual y la sección «Notas privadas» de la ficha muestra un aviso (la API responde 503).

- Solo crea una tabla nueva. No modifica ni borra datos existentes.
- RLS activada y sin políticas: solo el servidor, con service role y tras comprobar el rol de entrenador, puede leerla o escribirla. Clientes y anónimos no tienen acceso.

Cómo aplicarla:

1. Haz una copia de seguridad. En Supabase → Database → Backups, comprueba que existe una copia reciente o crea una (`pg_dump`).
2. En el SQL Editor, ejecuta el archivo completo.
3. Comprueba que existe la tabla:
   ```sql
   select count(*) from public.notas_entrenador;
   ```
   Debe devolver 0.
4. Abre la ficha de un cliente: «Notas privadas» ya permite añadir notas.

## 20261215100000_get_acwr_solo_propio.sql

Corrección de seguridad: `get_acwr` solo devuelve datos de quien la llama. No toca datos. Tiene reversión exacta (`…reversion.sql`). Procedimiento completo con copia de seguridad, auditoría, verificación y reversión en [`docs/seguridad/get_acwr.md`](../seguridad/get_acwr.md).

## 20261215110000_mcp_oauth_propio.sql

MCP para asistentes de IA (ChatGPT, Claude), de solo lectura. Crea el esquema privado `lidomare_mcp` y las funciones `public.mcp_*`, que solo puede ejecutar `service_role`.

- No toca tablas ni datos existentes, ni Auth, ni las claves JWT.
- Sin filas en `lidomare_mcp.accesos` nadie puede conectar nada.
- Reversión: `20261215110000_mcp_oauth_propio.reversion.sql`. Borra solo lo que crea esta migración.
- El procedimiento completo está en [`docs/mcp.md`](../mcp.md), en la sección «Activación del piloto».
