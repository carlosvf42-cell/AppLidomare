# MCP privado de entrenamientos (solo lectura)

**Estado: implementado y desactivado.** No se ha aplicado ninguna migración, no hay ningún usuario habilitado y el servidor OAuth de Supabase no está activado en producción. No se activa en producción hasta validar todo en staging (ver *Activación*).

---

## Guía rápida para el cliente

Antes de nada, tu entrenador tiene que habilitarte el acceso. Sin eso, la pantalla de autorización no te deja continuar.

### Conectar Claude

Funciona con cualquier plan, incluido Free (un conector personalizado).

1. Entra en claude.ai → **Ajustes → Conectores → Añadir conector personalizado**.
2. Rellena los dos campos:
   - Nombre: `Lido Mare`
   - URL: `https://<dominio-de-la-app>/api/mcp`
3. Pulsa **Conectar**. Se abre Lido Mare:
   - si no has iniciado sesión, inicia sesión con tu cuenta de siempre;
   - verás qué podrá ver el asistente; pulsa **Permitir**.
4. Pregunta, por ejemplo: «¿Cuáles son mis récords en press banca?»

### Conectar ChatGPT

Ahora mismo solo es posible en planes Business, Enterprise o Edu, y solo desde la web. Lo configura un administrador del espacio de trabajo.

1. chatgpt.com → **Plugins → + → Añadir servidor MCP personalizado**.
2. Pon la URL `https://<dominio-de-la-app>/api/mcp` y elige autenticación OAuth.
3. Sigue los mismos pasos 3 y 4 que en Claude.

### Desconectar

Cualquiera de estas opciones corta el acceso al momento:
- En la app: **Perfil → Asistentes conectados → Desconectar**. Se puede reconectar cuando quieras.
- Pedírselo a tu entrenador (revocación total).
- Quitar el conector en Claude o ChatGPT. Ojo: eso solo lo borra del asistente; para cortarlo también en Lido Mare, usa la primera opción.

### Qué puede ver el asistente

- **Sí:** tus sesiones completadas, series, récords, volumen y progreso.
- **Nunca:**
  - comentarios de sesión, notas del entrenador ni datos de salud;
  - datos de otras personas;
  - nada que permita modificar o borrar.

## Guía para el entrenador

En la ficha del cliente → **Asistente de IA (solo lectura)**:
- **Habilitar 90 días / Renovar 90 días.** Permite que ese cliente conecte su asistente. Se renueva conservando los asistentes que ya haya aprobado.
- **Revocar ya.** Desactiva el acceso y olvida todos sus asistentes; los tokens dejan de leer datos en la siguiente petición. Si después se vuelve a habilitar, el cliente tiene que desconectar y volver a conectar su asistente.

Para dar acceso a otro cliente basta con repetir el proceso: no hay nada específico de ninguna persona.

---

## Herramientas

Todas son de solo lectura y llevan `readOnlyHint: true`, `destructiveHint: false` y `openWorldHint: false`.

| Herramienta | Qué devuelve |
|---|---|
| `listar_sesiones` | Sesiones completadas (fecha, duración, RPE) con sus series. Filtros: `desde`, `hasta`, `limite`. |
| `records_personales` | Mejor serie por ejercicio y 1RM **estimado** (Epley). Filtros: `ejercicio`, `desde`, `hasta`. |
| `volumen` | Volumen, series y sesiones por semana o mes, y distribución muscular. |
| `progreso_ejercicio` | Evolución por sesión de un ejercicio. Parámetro obligatorio: `ejercicio`. |
| `buscar_ejercicios` | Ejercicios entrenados, con número de series y última fecha. |

Ninguna herramienta acepta `user_id`, email ni otro identificador de persona. Un parámetro no declarado se rechaza con `-32602`.

## Arquitectura

```
Asistente ──DCR + OAuth 2.1 + PKCE──> Supabase Auth (servidor OAuth, beta)
   │                                        │ pantalla de consentimiento: /oauth/consent (esta app)
   │                                        │   → /api/oauth/acceso y /api/oauth/autorizar (servidor)
   │ Bearer <token: sub, client_id, session_id>
   ▼
/api/mcp ──RPC con el MISMO token──> PostgREST ──> Postgres (RLS + barreras MCP)
```

### Capas de seguridad

Cada capa funciona por sí sola, sin depender de las demás.

1. **Consentimiento decidido en servidor** (`lib/mcp/consent.ts`). Solo se aprueba si se cumple todo esto:
   - el `redirect_uri` va a un host de `MCP_ALLOWED_REDIRECT_HOSTS` (https; http solo en localhost listado);
   - la solicitud pertenece a quien la aprueba;
   - el usuario tiene acceso vigente;
   - quien aprueba usa la sesión de la app, no un token de asistente.

   Al aprobar, ese `client_id` se vincula **solo a esa cuenta** en `mcp_access.allowed_client_ids`. Denegar siempre es posible.
2. **Verificación del token en `/api/mcp`** (`lib/mcp/token.ts`):
   - firma contra el JWKS, solo ES256 o RS256;
   - `iss`, `aud = authenticated`, `exp`;
   - `role`, `sub` (UUID) y presencia de `client_id`.

   Después, `auth.getUser` confirma que la sesión sigue viva. En modo estático, `client_id` también tiene que estar en `MCP_ALLOWED_CLIENT_IDS`.
3. **Base de datos** (`docs/migraciones-pendientes/20261214130000_mcp_solo_lectura.sql`):
   - **`mcp_access_ok()`**: exige fila habilitada, no revocada y no caducada; scope `training:read`; el `client_id` del token en la lista de **ese** usuario; y que la **sesión OAuth siga existiendo** en `auth.sessions`. Así, desconectar desde el perfil corta también el acceso directo a la API, sin esperar a que caduque el token.
   - **Lecturas**: solo con `mcp_mis_sesiones` y `mcp_mis_series` (SECURITY INVOKER, RLS del propio usuario, sin comentarios).
   - **Políticas RESTRICTIVAS** en todas las tablas de `public` y en `storage.objects`: un token con `client_id` no lee ni escribe nada directamente.
   - **`mcp_pre_request()`** (`pgrst.db_pre_request`): un token con `client_id` solo puede llamar a `/rpc/mcp_access_ok`, `/rpc/mcp_mis_sesiones` y `/rpc/mcp_mis_series`. Cualquier otra ruta de la API, incluidas funciones `SECURITY DEFINER` como `get_acwr` y vistas sin `security_invoker`, responde 403.
4. **Rutas de la app** (`requireUser` en `lib/auth/guards.ts`): un token con `client_id` recibe 403 en cualquier `/api/*` que no sea `/api/mcp`. Es necesario porque varias rutas usan service role y saltarían las barreras de la base de datos.
5. **Transporte**:
   - Streamable HTTP sin estado y respuestas JSON;
   - protocolo 2025-11-25, 2025-06-18 y 2025-03-26;
   - `Origin` validado;
   - 64 KB por petición y 60 peticiones/min por usuario.
6. **Interruptor**: si `MCP_ENABLED` no es `true`, o no hay ningún asistente admitido configurado, `/api/mcp`, los metadatos y el consentimiento responden 404.

### Registro dinámico (DCR) o clientes estáticos

| | DCR (recomendado) | Estático |
|---|---|---|
| Configuración | `MCP_ALLOWED_REDIRECT_HOSTS=claude.ai,chatgpt.com` y DCR activado en Supabase | `MCP_ALLOWED_CLIENT_IDS=<uuid>,…`, con los clientes creados a mano en Supabase |
| Claude | ✔ (Claude registra un cliente nuevo en cada conexión) | ✔ con «Your own OAuth client» (cliente público) |
| ChatGPT | ✔ (un cliente por conector) | ✔ con la URI `https://chatgpt.com/connector/oauth/<id>` copiada del conector |
| Riesgo | Cualquiera puede registrar clientes, pero solo se aprueban los que vuelven a un host admitido, y cada uno queda atado a una cuenta | Ninguno extra; más trabajo manual |

Supabase no admite CIMD (el `client_id` debe ser un UUID), así que Claude y ChatGPT recurren a DCR.

### Claves JWT asimétricas

- **El MCP las exige.** Valida contra el JWKS y rechaza HS256 a propósito.
- **La app no se ve afectada.** Valida las sesiones con `auth.getUser`, no localmente, y funciona igual con cualquier tipo de clave.
- **Cómo migrar** (Supabase → JWT Keys):
  1. «Migrate JWT secret».
  2. «Rotate keys» a ES256.
  3. Esperar al menos 1 h 15 min.
  4. Solo entonces revocar el secreto antiguo.

  Los tokens HS256 vigentes siguen aceptándose hasta revocarlo.
- **No se han tocado las claves de producción.**

## Auditoría previa (obligatoria antes de activar)

1. Ejecuta `docs/mcp/auditoria-seguridad.sql`. Es de solo lectura y devuelve un JSON con:
   - tablas con su RLS y grants;
   - políticas, funciones (y su definición si son `SECURITY DEFINER`) y vistas;
   - buckets de Storage;
   - pre-request de `authenticator`;
   - acceso a `auth.sessions`.
2. **`get_acwr`.** La app la llama desde el navegador con `p_user_id`. Si resulta ser `SECURITY DEFINER` sin comprobar `auth.uid()`, **ya es hoy un riesgo en producción**, con o sin MCP: cualquier usuario autenticado podría leer la carga de otro. Para corregirlo:
   - haz una copia de seguridad;
   - aplica `docs/migraciones-pendientes/20261214140000_get_acwr_seguro.sql`, que la pasa a `SECURITY INVOKER` y la retira de `anon`;
   - comprueba que el gráfico de carga sigue funcionando.
3. **Edge Functions.** Una función que acepte cualquier JWT de usuario también aceptaría un token de asistente, porque las barreras de Postgres no la cubren. Revisa cada una y rechaza tokens con `client_id`.
4. **`auth.sessions`.** Confirma en la auditoría que `postgres` puede leerla. Si no, la migración falla al crear `mcp_access_ok`: falla de forma segura y no se aplica nada.

## Pruebas

```bash
npm test                 # unitarias + PGlite con las migraciones reales (tests/mcp/*)
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 npm run build
npm run test:e2e         # recorridos de la app
npm run test:e2e:mcp     # conformidad OAuth/MCP extremo a extremo
```

`test:e2e:mcp` hace lo mismo que Claude o ChatGPT. Lo ejecuta contra un Supabase simulado que reproduce GoTrue OAuth 2.1 y PostgREST sobre PGlite, con tokens ES256 y las migraciones reales, y contra `next start`. Recorre estos pasos:
- 401 y metadatos del recurso;
- metadatos del servidor de autorización (emisor exacto, S256, DCR);
- registro dinámico;
- PKCE (un verificador incorrecto falla);
- consentimiento y token;
- `initialize`, `tools/list` y `tools/call`;
- el cliente B sin acceso, y A intentando aprobar la solicitud de B;
- un token de asistente intentando aprobar;
- la API de Supabase directa con el token (tablas, `get_acwr`, PATCH → 403);
- que la app normal no se ve afectada;
- tokens manipulados;
- revocación desde el perfil: el MCP, la API directa y el refresh se cortan al instante.

Se comprobó que la prueba detecta fallos reales, con dos sabotajes:
- quitar la pre-request: falla la comprobación de la API directa;
- quitar la comprobación de sesión: falla la de revocación.

**Contra staging** (nunca producción; el script se niega a usar el proyecto de producción), define estas variables antes de ejecutarlo:
- `E2E_APP_URL`, `E2E_SUPABASE_URL`, `E2E_ANON_KEY`;
- `E2E_A_EMAIL` / `E2E_A_PASSWORD`: cuenta ficticia **con** acceso;
- `E2E_B_EMAIL` / `E2E_B_PASSWORD`: cuenta ficticia **sin** acceso;
- `E2E_REDIRECT_URI`.

## Activación en staging

1. Crea un proyecto Supabase de staging (o una rama) con el esquema de producción y **sin datos reales**. Crea dos cuentas ficticias.
2. Aplica, por orden:
   - `20261214120000_notas_entrenador.sql`;
   - `20261214130000_mcp_solo_lectura.sql`, leyendo sus `WARNING`;
   - si procede, `20261214140000_get_acwr_seguro.sql`.

   Ejecuta la auditoría.
3. En JWT Keys, migra a ES256.
4. En Authentication → OAuth Server:
   - actívalo;
   - ruta de autorización `/oauth/consent`;
   - Site URL igual al dominio de staging, sin barra final;
   - activa el registro dinámico.
5. Comprueba con curl que `https://<ref>.supabase.co/.well-known/oauth-authorization-server/auth/v1` devuelve 200 con `S256` y `registration_endpoint`.
6. Variables del despliegue de staging (no en el repositorio):
   ```
   MCP_ENABLED=true
   MCP_ALLOWED_REDIRECT_HOSTS=claude.ai,chatgpt.com
   MCP_PUBLIC_URL=https://<dominio-staging>     # si difiere de NEXT_PUBLIC_SITE_URL
   ```
7. Habilita la cuenta ficticia A desde la ficha de cliente.
8. Ejecuta `npm run test:e2e:mcp` contra staging.
9. Conecta Claude y ChatGPT de verdad con la cuenta A y verifica:
   - el consentimiento;
   - las herramientas;
   - la desconexión desde el perfil;
   - la revocación por el entrenador;
   - que B no puede.

Solo con todo eso en verde se plantea producción, con copia de seguridad previa y decisión expresa.

## Desviaciones conocidas y límites

- **`aud` siempre es `authenticated`.** Supabase acepta el parámetro `resource` (RFC 8707) pero no lo pone en `aud`. Se compensa con el `client_id` vinculado por usuario y las barreras de la base de datos.
- **El token se reenvía a PostgREST.** La especificación MCP desaconseja el «token passthrough», pero aquí es deliberado: así los datos se leen con la RLS del propio usuario y no con service role.
- **Claude Code** (CLI) usa puertos locales aleatorios y Supabase exige coincidencia exacta del retorno, así que no está soportado. Claude web, escritorio y móvil sí.
- **Supabase OAuth Server está en beta** y no tiene API de administración de grants. La revocación por el entrenador se hace en `mcp_access`.
- **Auto-aprobación de Supabase.** Si el usuario ya había aprobado un asistente y el entrenador revoca y vuelve a habilitar, Supabase aprueba solo sin pasar por la pantalla, y ese asistente se queda sin datos. El usuario tiene que desconectarlo en su perfil y volver a conectarlo.

## Qué está verificado y qué no

- **Verificado en local:**
  - el flujo OAuth completo con DCR y PKCE contra un Supabase simulado que reproduce el comportamiento documentado;
  - el protocolo MCP;
  - el aislamiento y las barreras en Postgres;
  - la revocación inmediata.
- **Sin verificar:**
  - el servidor OAuth real de Supabase (sin proyecto de staging);
  - la conexión real desde Claude y ChatGPT;
  - el esquema, las políticas y `get_acwr` reales de producción (sin acceso a la base de datos).

  **No se debe prometer al cliente que conectará hasta pasar la activación en staging.**

Fuentes (consultadas el 14-12-2026):
- supabase.com/docs/guides/auth/oauth-server (getting-started, oauth-flows, token-security, mcp-authentication);
- supabase.com/docs/guides/auth/signing-keys;
- claude.com/docs/connectors/building/authentication;
- developers.openai.com/apps-sdk/build/auth;
- help.openai.com/en/articles/12584461;
- github.com/orgs/supabase/discussions/38022.

## Coste

- Supabase OAuth Server: sin coste adicional (beta, todos los planes). Cada usuario que conecta cuenta como MAU.
- No se añade ningún servicio de pago.
