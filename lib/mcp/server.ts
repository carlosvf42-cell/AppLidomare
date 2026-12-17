import { enPiloto, IMPORT_SCOPE, puedeImportar, SCOPE, type McpConfig } from "./config";
import type { McpData } from "./data";
import type { Identidad } from "./oauth/store";
import { PREFIX, sha256hex } from "./oauth/util";
import { IMPORT_TOOL, validarImportacion } from "./importWorkout";
import { runTool, ToolInputError, TOOLS } from "./tools";

/**
 * Servidor MCP mínimo, sin estado, sobre Streamable HTTP (respuestas JSON,
 * sin SSE). Solo POST con JSON-RPC 2.0. Es el "resource server" (RFC 9728)
 * del servidor de autorización OAuth 2.1 de la propia app.
 *
 * En CADA petición: token opaco del MCP → validado en la base de datos
 * (vigente, conexión no revocada, acceso habilitado y no caducado) → usuario
 * del piloto → datos SOLO de ese usuario.
 */

export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const LATEST = "2025-06-18";
const MAX_BODY = 64 * 1024;

export type McpDeps = {
  cfg: McpConfig;
  /** Busca el hash del token en la base de datos. null = no válido. */
  identify: (tokenHash: string) => Promise<Identidad | null>;
  dataFor: (identity: Identidad) => McpData;
  prepararImportacion?: (hash: string, payload: ReturnType<typeof validarImportacion>) => Promise<{id:string} | null>;
  rateLimit?: (key: string) => boolean;
};

type Json = Record<string, unknown>;

function json(status: number, body: unknown, extra: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extra },
  });
}

const quote = (s: string) => s.replace(/["\\]/g, "");

function authChallenge(cfg: McpConfig, status: 401 | 403, error?: string, description?: string) {
  const parts = [`resource_metadata="${cfg.resourceMetadataUrl}"`, `scope="${SCOPE}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${quote(description)}"`);
  return json(status, { error: error ?? "unauthorized", error_description: description ?? "Se requiere autorización" }, { "www-authenticate": `Bearer ${parts.join(", ")}` });
}

const rpcError = (id: unknown, code: number, message: string, status = 200) => json(status, { jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const rpcResult = (id: unknown, result: unknown) => json(200, { jsonrpc: "2.0", id, result });

function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = h.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

export async function handleMcp(req: Request, deps: McpDeps): Promise<Response> {
  const { cfg } = deps;
  if (!cfg.enabled) return json(404, { error: "not_found" });

  const origin = req.headers.get("origin");
  if (origin && !cfg.allowedOrigins.includes(origin)) return json(403, { error: "origin_not_allowed" });
  const cors: Record<string, string> = origin
    ? { "access-control-allow-origin": origin, vary: "Origin", "access-control-expose-headers": "www-authenticate, mcp-protocol-version" }
    : {};

  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...cors, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, accept" },
    });
  }
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" }, { allow: "POST, OPTIONS", ...cors });

  const withCors = (r: Response) => {
    for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
    return r;
  };

  // 1. Identidad: solo del token, validado en la base de datos.
  const token = bearer(req);
  if (!token) return withCors(authChallenge(cfg, 401));
  if (!token.startsWith(PREFIX.access) || token.length > 200) return withCors(authChallenge(cfg, 401, "invalid_token", "Token no válido"));
  let who: Identidad | null;
  try {
    who = await deps.identify(sha256hex(token));
  } catch {
    return withCors(json(503, { error: "temporarily_unavailable" }, { "retry-after": "5" }));
  }
  if (!who || who.resource !== cfg.resource) return withCors(authChallenge(cfg, 401, "invalid_token", "Token caducado, revocado o no válido"));
  if (!enPiloto(cfg, who.user_id)) return withCors(authChallenge(cfg, 403, "insufficient_scope", "El acceso para asistentes no está disponible para esta cuenta"));
  if (deps.rateLimit && !deps.rateLimit(who.user_id)) return withCors(json(429, { error: "rate_limited" }, { "retry-after": "60" }));

  // 2. Transporte.
  const pv = req.headers.get("mcp-protocol-version");
  if (pv && !SUPPORTED_VERSIONS.includes(pv)) return withCors(json(400, { error: "unsupported_protocol_version" }));
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return withCors(json(415, { error: "unsupported_media_type" }));
  const raw = await req.text();
  if (raw.length > MAX_BODY) return withCors(json(413, { error: "payload_too_large" }));
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return withCors(rpcError(null, -32700, "JSON no válido", 400));
  }
  if (Array.isArray(msg)) return withCors(rpcError(null, -32600, "No se admiten lotes", 400));
  if (!msg || typeof msg !== "object" || (msg as Json).jsonrpc !== "2.0") return withCors(rpcError(null, -32600, "Petición JSON-RPC no válida", 400));
  const m = msg as Json;
  // Notificaciones y respuestas: aceptadas sin cuerpo.
  if (m.id === undefined || typeof m.method !== "string") return withCors(new Response(null, { status: 202 }));
  const id = m.id;
  if (!(typeof id === "string" || typeof id === "number")) return withCors(rpcError(null, -32600, "id no válido", 400));

  const data = deps.dataFor(who);
  const importa = puedeImportar(cfg, who.user_id) && who.scope.split(" ").includes(IMPORT_SCOPE) && !!deps.prepararImportacion;

  const params = (m.params && typeof m.params === "object" ? m.params : {}) as Json;
  switch (m.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : LATEST;
      return withCors(
        rpcResult(id, {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : LATEST,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "lidomare-entrenos", title: "Lido Mare · mis entrenamientos", version: "1.0.0" },
          instructions:
            (importa ? "Puedes preparar una importación para que el titular la confirme en Lido Mare. Nunca puedes guardar, modificar ni borrar por tu cuenta. " : "") + "Acceso de SOLO LECTURA a los entrenamientos del usuario que ha autorizado la conexión (sesiones, series, récords, volumen, progreso). No hay acceso a datos de otras personas. Cada resultado incluye fecha_hoy para interpretar «esta semana» o «hace 3 meses». El 1RM es siempre una estimación. Empieza por resumen_entrenamiento si la pregunta es general.",
        })
      );
    }
    case "ping":
      return withCors(rpcResult(id, {}));
    case "tools/list":
      return withCors(rpcResult(id, { tools: importa ? [...TOOLS, IMPORT_TOOL] : TOOLS }));
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      try {
        if (name === IMPORT_TOOL.name && importa) {
          const preview = await deps.prepararImportacion!(sha256hex(token), validarImportacion(params.arguments));
          if (!preview) throw new ToolInputError("No se pudo preparar la importación.");
          const out = { ...preview, estado: "pendiente_de_confirmacion", revisar_en: `${cfg.site}/oauth/importar?id=${encodeURIComponent(preview.id)}` };
          return withCors(rpcResult(id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out }));
        }
        const r = await runTool(name, params.arguments, data);
        return withCors(rpcResult(id, { content: [{ type: "text", text: JSON.stringify(r.structured) }], structuredContent: r.structured, isError: false }));
      } catch (e) {
        if (e instanceof ToolInputError) return withCors(rpcError(id, -32602, e.message));
        return withCors(rpcResult(id, { content: [{ type: "text", text: "No se pudieron leer los datos. Inténtalo más tarde." }], isError: true }));
      }
    }
    default:
      return withCors(rpcError(id, -32601, "Método no encontrado"));
  }
}
