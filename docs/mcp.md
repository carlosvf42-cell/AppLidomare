# MCP de Lidomare: tus entrenamientos en ChatGPT y Claude

Cada cliente puede conectar su propio asistente (ChatGPT o Claude) para hacerle preguntas sobre sus entrenamientos. El asistente **solo puede leer los datos de ese cliente** y nunca puede modificar nada.

> **Estado:** implementado y probado con datos ficticios, pero **no activado**. Sin la migración y sin las variables de entorno, todo responde 404 y no se ve nada en la app. Falta la validación con ChatGPT y Claude reales (ver «Activación del piloto»).

## 1. Cómo funciona

```
ChatGPT / Claude ──(1) descubre──▶ /.well-known/oauth-protected-resource/api/mcp
                 ──(2) se registra (DCR o CIMD)──▶ /api/oauth/register
                 ──(3) abre en el navegador──▶ /oauth/authorize  ← el usuario inicia sesión en Lido Mare y pulsa «Permitir»
                 ──(4) canjea el código (PKCE)──▶ /api/oauth/token  → lmat_… (1 h) + lmrt_… (30 días, rota)
                 ──(5) usa las herramientas──▶ /api/mcp  (Bearer lmat_…)
```

- **La app es su propio servidor OAuth 2.1.** No se usa el servidor OAuth de Supabase, no se activa nada de forma global y no se tocan las claves JWT.
- **Las credenciales del MCP son cadenas aleatorias opacas de 256 bits** (`lmat_`, `lmrt_`), no JWT. En la base de datos solo se guarda su SHA-256.
- **Supabase las rechaza siempre**, porque PostgREST, Auth y Storage solo aceptan JWT firmados por el proyecto.
- **Las rutas de la app también las rechazan.** `requireUser` las descarta antes de enviarlas a ningún sitio.
- **El estado OAuth vive en un esquema privado** (`lidomare_mcp`) que la API REST de Supabase no expone. Se gestiona con funciones `public.mcp_*` que solo puede ejecutar `service_role`, es decir, el servidor de la app. Cada paso delicado es atómico en Postgres: canjear un código, rotar un refresh token y revocar.

### Barreras en cada petición a `/api/mcp`

1. **Token de acceso vigente.** Debe existir, no estar caducado (1 h) ni revocado, y estar emitido para este recurso.
2. **Conexión no revocada**, ni por el usuario ni por el entrenador.
3. **Acceso del usuario habilitado y no caducado**, en `lidomare_mcp.accesos`.
4. **Usuario incluido en el piloto** (`MCP_PILOT_USER_IDS`).
5. **Los datos salen solo del usuario del token.**
   - Las herramientas no aceptan identificadores de personas (`additionalProperties: false`).
   - Todas las consultas filtran por el usuario del token.
   - El detalle de una sesión solo se lee si esa sesión es suya.
6. **Solo lectura.** No existe ninguna herramienta de escritura y todas se anuncian con `readOnlyHint: true`.

### Protección del flujo OAuth

- **PKCE S256 obligatorio.** Cada código es de un solo uso y caduca en 5 minutos. Reutilizar un código revoca la conexión que creó.
- **Retornos (`redirect_uri`) en una lista cerrada:**
  - Claude: `https://claude.ai/api/mcp/auth_callback` y `https://claude.com/api/mcp/auth_callback`;
  - ChatGPT: `https://chatgpt.com/connector_platform_oauth_redirect` y `https://chatgpt.com/connector/oauth/{id}`.

  Un retorno que no está en la lista se rechaza al registrarse y al autorizar, y nunca se redirige a él.
- **El nombre que ve el usuario («Claude», «ChatGPT») se deduce del retorno verificado**, no de lo que el cliente dice de sí mismo.
- **CIMD (client_id por URL):** solo se descargan documentos de `claude.ai`, `claude.com` y `chatgpt.com`, sin seguir redirecciones, con un límite de 5 s y 16 KB.
- **La respuesta de autorización incluye `iss`** (RFC 9207). `resource` (RFC 8707) se comprueba al autorizar y al canjear.
- **Rotación de refresh tokens.** Un refresh token reutilizado pasados 2 minutos revoca la conexión entera; dentro de esos 2 minutos (reintentos de red) solo se rechaza.
- **La pantalla de autorización** exige la sesión de la app y no se puede incrustar en otra web (`X-Frame-Options: DENY`). La decisión se envía con la sesión en la cabecera, no en cookies, así que no hay riesgo de CSRF.

## 2. Qué puede consultar el asistente

| Herramienta | Para preguntas como… |
|---|---|
| `resumen_entrenamiento` | «¿Cómo voy?», «¿qué grupos musculares he entrenado menos?» |
| `listar_sesiones` | «¿Qué he entrenado este mes?» |
| `detalle_sesion` | «¿Qué hice en mi último entrenamiento?» (fuerza, cardio y funcional) |
| `records_personales` | «¿Cuál es mi récord en press banca?» (1RM siempre marcado como estimado) |
| `progreso_ejercicio` | «¿Cuánto he mejorado en sentadilla en 3 meses?», «¿cómo evoluciona mi fuerza?» |
| `volumen` | «¿Cuántas series de pecho he hecho esta semana?» |
| `comparar_periodos` | «Compara este mes con el anterior» |
| `buscar_ejercicios` | «¿Qué ejercicios he hecho?» |

Cada resultado incluye `fecha_hoy` para que el asistente interprete bien «esta semana» o «hace 3 meses».

**Nunca se leen:**
- comentarios de las sesiones;
- notas privadas del entrenador;
- datos de salud (wellness, valoraciones);
- perfil;
- datos de otras personas.

## 3. En la app

- **Perfil → «Conectar con IA»**, visible solo para los usuarios del piloto con acceso habilitado. Incluye:
  - la dirección que hay que pegar, con un botón «Copiar»;
  - los pasos para Claude y para ChatGPT;
  - los asistentes conectados, con la fecha de conexión y de último uso;
  - los botones «Desconectar» y «Desconectar todos», que funcionan al instante.
- **Ficha del cliente (entrenador) → «Asistente de IA».** Permite habilitar el acceso 90 días o revocarlo. Revocar desconecta todos los asistentes del cliente.
  - Solo se puede habilitar a quien está en `MCP_PILOT_USER_IDS`.
  - Solo aparece en clientes Antifrágil del piloto.
- **Al resto de clientes no les cambia nada:** no ven ninguna sección nueva.

## 4. Pruebas (sin datos reales)

| Prueba | Qué cubre | Resultado |
|---|---|---|
| `tests/mcp/sql.test.ts` | Migración real en Postgres (PGlite): permisos (anon y authenticated no ejecutan nada, RLS sin políticas), código de un solo uso, PKCE, rotación y reutilización, revocación, caducidad, aislamiento, reversión | 19/19 |
| `tests/mcp/oauth.test.ts` | Metadatos RFC 9728 y 8414, DCR, lista de retornos, validación de la autorización (sin redirecciones abiertas), endpoint de token (form y JSON, Basic, errores `invalid_grant`), revocación RFC 7009, CIMD (host no admitido no se descarga) | 22/22 |
| `tests/mcp/server.test.ts` | `/api/mcp` con tokens emitidos por el flujo real: 401/403/404/429/503, protocolo, aislamiento entre A y B en todas las herramientas, ausencia de comentarios, notas y salud, no escritura, y las preguntas de ejemplo | 21/21 |
| `tests/mcp/tokens-app.test.ts` | Credenciales del MCP en las rutas de la app (401 sin llegar a Supabase), «Conectar con IA» solo para el piloto, desconectar solo lo propio, habilitar y revocar del entrenador | 11/11 |
| `tests/e2e/mcp-e2e.mjs` | `next start` (build de producción) con el **SDK oficial de MCP** como cliente independiente: descubrimiento, DCR, PKCE, consentimiento, herramientas, recorrido estilo ChatGPT, aislamiento, escritura imposible, renovación, desconexión, piloto, revocación del entrenador | 10/10 |
| `tests/e2e/smoke.mjs` | La app con el MCP **apagado**: todo lo del MCP responde 404 y no se ve nada; el resto de recorridos sin cambios | 28/28 |

**Las pruebas detectan fallos reales.** Se rompió a propósito cada barrera, una cada vez, y en los 14 casos alguna prueba falla:
- piloto, recurso, retornos, PKCE, rotación, revocación y permisos de `anon`;
- token aceptado en la app, datos de otro usuario, comentario expuesto, CIMD de cualquier host y sección visible fuera del piloto.

**Esto NO valida la conexión real con ChatGPT y Claude.** Esa validación es el paso 7 del procedimiento.

## 5. Activación del piloto (requiere aprobación)

Lo hacen Carlos o Machaca, por orden. Cada paso se puede deshacer.

**0. Antes de empezar.** Conviene aplicar primero la corrección de `get_acwr` (`docs/seguridad/get_acwr.md`). Es independiente del MCP.

**1. Copia de seguridad.** En Supabase («LidoMare App») → Database → Backups, comprueba que hay una copia de hoy o de ayer. Con PITR, anota la hora.

**2. Migración.** En el SQL Editor, ejecuta `docs/migraciones-pendientes/20261215110000_mcp_oauth_propio.sql`. Después comprueba que nadie más que el servidor puede usarla. Debe devolver `0`:

```sql
select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where ((n.nspname = 'public' and p.proname like 'mcp\_%') or n.nspname = 'lidomare_mcp')
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
```

**3. Tu id de usuario.** En el SQL Editor, con tu propio correo:

```sql
select id from auth.users where email = 'TU-CORREO';
```

Ese id es lo único que se usa: tu correo no aparece en el código ni en la configuración.

**4. Publicar el código dormido.** Fusiona `feat/lidomare-mcp` en `main`.
- Sin variables nuevas no cambia nada. El smoke test lo comprueba: todo lo del MCP responde 404.
- Tras el despliegue, comprueba que `https://app-lidomare.vercel.app/.well-known/oauth-authorization-server` sigue dando 404.

**5. Activar solo para ti.** En Vercel → proyecto → Settings → Environment Variables → Production, añade:
- `MCP_ENABLED` = `true`
- `MCP_PILOT_USER_IDS` = el id del paso 3

Comprueba que `NEXT_PUBLIC_SITE_URL` es `https://app-lidomare.vercel.app` y vuelve a desplegar. José Ferrer y el resto de clientes **no** están en la lista: no ven nada ni pueden conectarse.

> ¿Por qué producción y no una preview? Claude y ChatGPT tienen que llegar a la URL desde internet. Las previews de Vercel suelen estar protegidas y piden iniciar sesión en Vercel, así que el asistente no puede entrar. Además, la base de datos es la misma en ambos casos. Con la lista de piloto, el efecto en producción se limita a tu cuenta.

**6. Habilitar tu acceso (30 días).** En el SQL Editor:

```sql
select public.mcp_acceso_habilitar('TU-ID'::uuid, 30, 'piloto');
```

También se puede hacer desde la ficha, «Habilitar 90 días», si tu cuenta es cliente Antifrágil.

Comprobaciones reales, sin datos de nadie:
- `https://app-lidomare.vercel.app/.well-known/oauth-protected-resource/api/mcp` devuelve `resource: https://app-lidomare.vercel.app/api/mcp`.
- `curl -i -X POST https://app-lidomare.vercel.app/api/mcp` devuelve 401 con `WWW-Authenticate`.
- Con la clave anónima pública, Supabase tiene que rechazar las funciones del MCP con un error de permiso:
  ```bash
  curl -s -X POST 'https://<REF>.supabase.co/rest/v1/rpc/mcp_acceso_estado' \
    -H 'apikey: <ANON_KEY>' -H 'content-type: application/json' \
    -d '{"p_user_id":"00000000-0000-4000-8000-000000000000"}'
  ```
- En la app, Perfil muestra «Conectar con IA» con la dirección. En otra cuenta de cliente no aparece.

**7. Conectar Claude** (lo haces tú, en tu cuenta):
1. Abre https://claude.ai/customize/connectors → «Add» → «Add custom connector».
2. Nombre: `Lido Mare`. URL: `https://app-lidomare.vercel.app/api/mcp`. Pulsa «Add».
3. Pulsa «Connect». Se abre Lido Mare (inicia sesión si te lo pide) y pulsa **Permitir**.
4. En un chat nuevo, activa «Lido Mare» en el menú de herramientas y pregunta:
   - «¿Cuál es mi récord en press banca?»
   - «¿Qué hice en mi último entrenamiento?»
   - «¿Cuántas series de pecho he hecho esta semana?»
   - «¿Qué grupos musculares he entrenado menos?»
   - «¿Cuánto he mejorado en sentadilla en los últimos 3 meses?»
   - «¿Cómo ha evolucionado mi fuerza?»

En el plan Free de Claude solo se admite un conector personalizado.

**8. Conectar ChatGPT** (en el navegador del ordenador):
1. Abre https://chatgpt.com/plugins → «+» → «Add custom MCP server». Si no aparece, activa el modo desarrollador en Settings → Apps → Advanced settings.
2. Nombre `Lido Mare`, URL `https://app-lidomare.vercel.app/api/mcp`, autenticación OAuth.
3. Se abre Lido Mare: **Permitir**.
4. En un chat nuevo, elige Lido Mare en «+» y haz las mismas preguntas.

**9. Comprobar la revocación con los asistentes reales:**
1. En Perfil → Conectar con IA, pulsa «Desconectar» en uno de los dos asistentes.
2. La siguiente pregunta en ese asistente debe fallar o pedir reconectar.
3. El otro asistente debe seguir funcionando.
4. Vuelve a conectar el que desconectaste.

**Si algo falla, anota:**
- el mensaje exacto del asistente;
- la hora;
- el paso en el que ocurrió.

En Vercel → Logs, filtra por `/api/oauth` y `/api/mcp`: las respuestas incluyen `error` y `error_description` OAuth y no contienen datos. Si el problema está en el registro por URL (CIMD), añade la variable `MCP_CIMD=false` y vuelve a desplegar. Los asistentes pasarán a usar el registro dinámico.

## 6. Revocar y desactivar

| Qué | Cómo | Efecto |
|---|---|---|
| El usuario desconecta un asistente | Perfil → Conectar con IA → Desconectar | Inmediato: el token y la renovación dejan de valer |
| El entrenador revoca a un cliente | Ficha → Asistente de IA → Revocar ya (o `select public.mcp_acceso_revocar('ID'::uuid);`) | Inmediato: todas sus conexiones |
| Apagar el MCP entero | Vercel: `MCP_ENABLED` vacío o `false`, y volver a desplegar | Todo responde 404 |
| Deshacer la migración | `20261215110000_mcp_oauth_propio.reversion.sql` | Borra el esquema `lidomare_mcp` y las funciones `mcp_*`; no toca nada más |

El acceso caduca solo en la fecha indicada (30 días en el piloto). Para renovarlo, ejecuta de nuevo `mcp_acceso_habilitar`.

## 7. Habilitar a otros clientes (después del piloto)

1. Añade su id a `MCP_PILOT_USER_IDS`, separado por comas, y vuelve a desplegar. Cuando se quiera abrir a todos, usa `*`. Así, el acceso de cada cliente depende solo de lo que habilite su entrenador.
2. El entrenador abre su ficha → «Asistente de IA» → «Habilitar 90 días».
3. El cliente ve «Conectar con IA» en su perfil y sigue los pasos.

Cada cliente conecta su propio asistente, con su propia cuenta, y solo ve sus datos. José Ferrer **no** está habilitado.

## 8. Límites conocidos

- **El límite de peticiones (60 por minuto y usuario) es por instancia de Vercel.** Es orientativo, no global.
- **Los menús de ChatGPT y Claude cambian con frecuencia.** Los pasos se revisaron en la documentación oficial (claude.com/docs/connectors y developers.openai.com) el 15-12-2026.
- **`detalle_sesion` sin argumentos devuelve la sesión completada más reciente.** Si hay dos el mismo día, elige una de las dos; el asistente puede pedir otra por su `sesion_id`.
- **Retornos (`redirect_uri`) de los asistentes:** si ChatGPT o Claude cambian el suyo, el registro falla con `invalid_redirect_uri`. Se añade con `MCP_REDIRECT_URIS_EXTRA` sin tocar código.
- **Claude Code y MCP Inspector** usan retornos `http://localhost`. Solo se admiten con `MCP_PERMITIR_LOCALHOST=true`, desactivado por defecto.

## Variables de entorno

| Variable | Valor | Obligatoria |
|---|---|---|
| `MCP_ENABLED` | `true` para activar | Sí |
| `MCP_PILOT_USER_IDS` | ids separados por comas, o `*` | Sí (vacía = nadie) |
| `NEXT_PUBLIC_SITE_URL` | `https://app-lidomare.vercel.app` (ya existe) | Sí |
| `SUPABASE_SERVICE_ROLE_KEY` | ya existe; solo la usa el servidor | Sí |
| `MCP_CIMD` | `false` para no anunciar CIMD | No |
| `MCP_REDIRECT_URIS_EXTRA`, `MCP_CIMD_HOSTS`, `MCP_PERMITIR_LOCALHOST`, `MCP_ALLOWED_ORIGINS`, `MCP_PUBLIC_URL` | ver `.env.example` | No |

### Piloto separado: importar una sola sesión de fuerza

Requiere aplicar primero `20261217110000_mcp_importar_entreno.sql` y añadir únicamente el titular autorizado a `MCP_IMPORT_USER_IDS` (sin comodín, además del piloto de lectura vigente). Las conexiones existentes siguen siendo de solo lectura. El asistente debe solicitar expresamente `scope=entrenos:leer entrenos:importar` al reconectar y el titular debe aceptar ese permiso. Si el asistente no pide ningún alcance, el titular que esté en el piloto de importación puede activar la casilla adicional en Lido Mare (sin marcar inicialmente); si el asistente pide explícitamente solo lectura, se respeta esa solicitud.

El asistente llama solo a `preparar_importacion_entreno`. Devuelve una revisión privada de 15 minutos. El titular abre el enlace de Lido Mare, comprueba los datos y pulsa **Confirmar y guardar entrenamiento**. El asistente no puede confirmar, corregir ni borrar nada; su token no sirve en la pantalla de confirmación. No se duplica una importación ya confirmada ni una sesión completada del mismo titular de origen usuario con el mismo día y todas las series idénticas. Tras confirmar se elimina el detalle de la vista previa y se conserva la huella y la referencia a la sesión. Las vistas previas sin confirmar no se pueden usar tras 15 minutos y se limpian en la siguiente solicitud del titular.

Ejemplo de entrada canónica:

```json
{"fecha":"2026-12-10","duracion_minutos":33,"ejercicios":[{"nombre":"Press banca","series":[{"repeticiones":10,"peso":45},{"repeticiones":8,"peso":null}]}]}
```

Para Rocky/Lido con `sesiones[0].fuerza`: si el archivo trae más de una sesión, identifica primero la elegida. Conserva su fecha ISO y duración entera en minutos (null si se desconoce). Agrupa solo series de fuerza completadas por nombre de catálogo (`nombre`), ordena por `numero_serie` y convierte cada serie a `{repeticiones, peso}`; usa null si falta peso, no cero, y no inventes repeticiones. No envíes identificadores del cliente, sesión, catálogo o registros del archivo. Nombres ambiguos o inexistentes deben aclararse con el usuario, no adivinarse. No se admiten cardio, wellness, valoraciones o notas en este piloto.

Prueba local de SQL sin datos reales: `node tests/e2e/mcp-import-local.mjs`. Para apagar el piloto retira `MCP_IMPORT_USER_IDS`; no se borran sesiones. La reversión SQL retira vistas previas y funciones de importación, sin cambiar lecturas ni sesiones ya creadas.
