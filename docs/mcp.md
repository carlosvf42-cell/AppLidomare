# MCP privado de entrenamientos (solo lectura)

Estado: **implementado y desactivado**. No hay ninguna migración aplicada, ningún usuario habilitado ni ningún cliente OAuth registrado. Este documento explica cómo revisarlo, probarlo y activarlo.

## Qué hace

Es un servidor MCP remoto en `POST /api/mcp`. Permite que un cliente concreto consulte **sus propias** sesiones y estadísticas desde un asistente compatible con MCP. Es reutilizable para otros clientes: cada acceso se habilita por usuario.

Herramientas, todas de solo lectura (`readOnlyHint: true`):

| Herramienta | Qué devuelve |
|---|---|
| `listar_sesiones` | Sesiones completadas (fecha, duración, RPE) con sus series hechas. Filtros: `desde`, `hasta`, `limite`. |
| `records_personales` | Mejor serie por ejercicio (peso, repeticiones, fecha) y 1RM **estimado** (Epley). Filtros: `ejercicio`, `desde`, `hasta`. |
| `volumen` | Volumen, series y sesiones por semana o mes, y distribución muscular. Filtros: `desde`, `hasta`, `agrupar`. |
| `progreso_ejercicio` | Evolución por sesión de un ejercicio. Parámetros: `ejercicio` (obligatorio), `desde`, `hasta`. |
| `buscar_ejercicios` | Ejercicios entrenados, con número de series y última fecha. Filtro: `texto`. |

Lo que no se expone nunca:
- Comentarios de sesión, notas privadas del entrenador y datos de salud o bienestar.
- Datos de otras personas.
- Cualquier escritura.

Ninguna herramienta acepta `user_id`, email ni otro identificador de persona. Un parámetro no declarado se rechaza con `-32602`.

## Arquitectura y seguridad

```
Asistente MCP ──OAuth 2.1 + PKCE──> Supabase Auth (servidor OAuth)
      │                                   │ consentimiento: /oauth/consent (esta app)
      │ Bearer <access token>             │
      ▼                                   ▼
/api/mcp (resource server) ──RPC con el MISMO token──> Postgres (RLS)
```

1. **Identidad.** Sale solo del token verificado (`lib/mcp/token.ts`). Se comprueba:
   - firma contra el JWKS del proyecto (solo ES256/RS256);
   - `iss = <SUPABASE_URL>/auth/v1`, `aud = authenticated`, `exp`/`iat`;
   - `role = authenticated`, que `sub` sea un UUID y que no sea un usuario anónimo;
   - que exista `client_id` y figure en `MCP_ALLOWED_CLIENT_IDS`.

   Después, `auth.getUser(token)` confirma que la sesión sigue viva.
2. **Datos.** No se usa service role. El servidor llama por RPC, **con el token del usuario**, a `mcp_mis_sesiones` y `mcp_mis_series` (SECURITY INVOKER). Por tanto se aplica la RLS normal, se filtra por `auth.uid()` y cada fila exige `mcp_access_ok()`.
3. **Scope.** Supabase no admite scopes propios en el token, así que el permiso `training:read` vive en la tabla `mcp_access` y se comprueba en cada consulta. Esa comprobación incluye: habilitado, no revocado, no caducado y `client_id` del token en `allowed_client_ids`.
4. **Contención del token.** El cliente MCP tiene el token y podría usarlo directamente contra la API REST de Supabase. Por eso la migración añade, en **todas** las tablas de `public`, políticas RESTRICTIVAS para los tokens con `client_id`:
   - ninguna escritura;
   - ninguna lectura directa.

   Solo se puede leer a través de las funciones `mcp_mis_*`, que activan `lidomare.mcp_read` con su cláusula `SET`, una variable que la API REST no puede fijar. Los tokens normales de la app no llevan `client_id` y no se ven afectados.
5. **Transporte.** Streamable HTTP sin estado, respuestas JSON y sin SSE.
   - Versiones de protocolo: 2025-11-25, 2025-06-18 y 2025-03-26.
   - Se valida `Origin` (lista `MCP_ALLOWED_ORIGINS`).
   - Límites: 64 KB por petición y 60 peticiones/minuto por usuario (por instancia).
   - Sin token: `401` con `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/api/mcp"`.
6. **Desactivado.** Si `MCP_ENABLED` no es exactamente `true`, `/api/mcp` y `/.well-known/oauth-protected-resource*` responden 404 y la pantalla de consentimiento no permite autorizar.

Archivos:
- `lib/mcp/{config,token,data,tools,server,runtime,metadataRoute}.ts`
- `app/api/mcp/route.ts`
- `app/.well-known/oauth-protected-resource/**`
- `app/oauth/consent/page.tsx`
- `app/api/oauth/acceso/route.ts`
- `docs/migraciones-pendientes/20261214130000_mcp_solo_lectura.sql` (fuera de `supabase/migrations/` a propósito: no se aplica sola)

## Pruebas locales (sin red ni datos reales)

```bash
npm test              # incluye tests/mcp/*: PGlite con las migraciones reales + tokens ES256 firmados en local
npm run test:e2e      # requiere `next build` con NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
```

Qué cubren, siempre con dos clientes ficticios:
- llamada anónima;
- token caducado, con firma ajena, con emisor o audiencia incorrectos, o mal formado;
- token de sesión normal sin `client_id`;
- cliente OAuth no permitido;
- usuario no habilitado;
- revocación y caducidad;
- petición de datos ajenos por parámetro (`user_id`, `email`, `sub`);
- lectura o escritura directa de tablas con el token OAuth;
- ausencia de comentarios y notas en las respuestas;
- funcionamiento normal de la app con un token de sesión.

Supuesto de esas pruebas: las políticas RLS base de producción se **aproximan** con «solo filas propias» (ver `tests/helpers/pgSupabase.ts`), porque no se ha podido leer el esquema real.

## Activación (cuando se decida)

Haz cada paso primero en un proyecto de **staging**.

1. **Revisa el esquema real.**
   - Comprueba que `sesiones`, `series_realizadas`, `ejercicios` y `entrenos_antifragil` tienen las columnas que usan las funciones y RLS de solo filas propias.
   - Revisa también las funciones `SECURITY DEFINER` existentes que reciban un id de usuario (por ejemplo `get_acwr(p_user_id)`). Las políticas no las contienen: si devuelven datos de cualquier `p_user_id`, cualquier token, OAuth o normal, podría usarlas. Corrígelas antes de activar.
2. **Aplica la migración** `20261214130000_mcp_solo_lectura.sql`.
   - Lee los `WARNING`: listan las tablas de `public` sin RLS, en las que los tokens OAuth **no** quedan contenidos.
   - Si después creas tablas nuevas, ejecuta `select public.mcp_apply_guards();`.
3. **Claves JWT asimétricas.** En Supabase → Project Settings → JWT Keys, migra a claves asimétricas (ES256 o RS256). Con HS256 el verificador rechaza todos los tokens, a propósito.
4. **Servidor OAuth.** En Supabase → Authentication → OAuth Server (beta):
   - actívalo y fija la ruta de autorización `/oauth/consent`;
   - deja la Site URL **sin barra final**;
   - el registro dinámico (DCR) es opcional: si no hace falta, mejor registrar el cliente a mano.
5. **Registra el cliente OAuth** del asistente con su URI de redirección exacta.
   - ChatGPT usa una URI por conector, del estilo `https://chatgpt.com/connector/oauth/<id>`, que se ve al crear el conector.
   - Anota el `client_id`.
6. **Variables de entorno** en el despliegue, no en el repositorio:
   ```
   MCP_ENABLED=true
   MCP_ALLOWED_CLIENT_IDS=<client_id>[,<otro>]
   MCP_PUBLIC_URL=https://<dominio-de-la-app>        # si difiere de NEXT_PUBLIC_SITE_URL
   MCP_ALLOWED_ORIGINS=                              # vacío salvo clientes de navegador
   ```
7. **Habilita al usuario**, por SQL o con service role, nunca desde la app:
   ```sql
   insert into public.mcp_access (user_id, enabled, allowed_client_ids, expires_at, nota)
   values ('<uuid-del-usuario>', true, array['<client_id>'], now() + interval '90 days', 'piloto MCP');
   ```
8. **Prueba.** Conecta el asistente con la URL `https://<dominio>/api/mcp` y verifica:
   - el consentimiento;
   - `tools/list`;
   - una llamada a una herramienta;
   - que un segundo usuario de prueba no ve nada.

## Revocación

Inmediata en datos:
```sql
update public.mcp_access set revoked_at = now() where user_id = '<uuid>';
```

Además:
- **Revocar el grant OAuth.** El usuario lo hace desde su sesión con `supabase.auth.oauth.revokeGrant(<client_id>)`, o se revoca desde el panel de Supabase. Así se invalidan los refresh tokens; el access token caduca en ≤ 1 h, pero `mcp_access` ya bloquea los datos.
- **Apagar todo.** `MCP_ENABLED` vacío o `false`, y redesplegar.
- **Ojo:** un `signOut()` global del usuario también revoca sus grants OAuth. La app ya usa `signOut({ scope: "local" })`.

## Compatibilidad: qué está verificado y qué no

- **Verificado en local:**
  - protocolo JSON-RPC (initialize, tools/list, tools/call, ping, notificaciones);
  - 401 con `WWW-Authenticate` y metadatos RFC 9728;
  - verificación de tokens firmados como los de Supabase;
  - aislamiento en Postgres (PGlite).
- **No verificado (requiere activar el servidor OAuth de Supabase y una cuenta del asistente):**
  - el flujo OAuth real extremo a extremo;
  - el consentimiento con un `authorization_id` real;
  - la conexión desde ChatGPT o Claude.
- **ChatGPT.** Según la documentación de OpenAI, los conectores MCP remotos admiten OAuth con PKCE, Streamable HTTP y metadatos de recurso protegido. Sin embargo:
  - la disponibilidad depende del plan y del «modo desarrollador» o conectores de la cuenta, y la documentación pública no es consistente sobre en qué planes y pantallas se añaden;
  - no está confirmado que ChatGPT acepte el servidor de autorización de Supabase, que no documenta el parámetro `resource` (RFC 8707) ni CIMD;
  - **no se debe prometer que conectará hasta probarlo en staging.**
- **Claude** (conectores personalizados): admite servidores MCP remotos con OAuth. Tampoco está probado con este servidor.

Fuentes consultadas:
- https://supabase.com/docs/guides/auth/oauth-server
- https://supabase.com/docs/guides/auth/oauth-server/getting-started
- https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication
- https://developers.openai.com/api/docs/mcp
- https://github.com/orgs/supabase/discussions/38022

## Coste

- Supabase OAuth Server: sin coste adicional según su documentación (beta, todos los planes).
- No se añade ningún servicio de pago.
