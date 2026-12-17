import { expect } from "vitest";
import { createMcpDb, pgRpc } from "./pgMcp.mjs";
import { seedWorld, IDS } from "./setup";
import type { FakeSupabase } from "./fakeSupabase";
import { mcpConfig, type McpConfig } from "@/lib/mcp/config";
import { oauthStore, type OAuthStore } from "@/lib/mcp/oauth/store";
import { handleRegister, handleToken } from "@/lib/mcp/oauth/endpoints";
import { decidirSolicitud } from "@/lib/mcp/oauth/usuario";
import { pkceChallenge, newSecret } from "@/lib/mcp/oauth/util";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Mundo de prueba del MCP. Datos 100 % ficticios.
 * - App (FakeSupabase): sesiones, series, cardio y funcional de A y B, más
 *   datos que el MCP NUNCA debe devolver (comentarios, notas, salud).
 * - Estado OAuth: PGlite con la migración real.
 */
export const SITE = "https://app.example.test";
export const RESOURCE = `${SITE}/api/mcp`;
export const CLAUDE_CB = "https://claude.ai/api/mcp/auth_callback";
export const CHATGPT_CB = "https://chatgpt.com/connector_platform_oauth_redirect";
export const HOY = "2026-12-15";
export const SECRETOS = ["COMENTARIO-PRIVADO-A", "COMENTARIO-PRIVADO-B", "NOTA-PRIVADA-ENTRENADOR", "DOLOR-PRIVADO", "cliente.b@example.test", "121.5"];

export const F = {
  press: "e0000000-0000-4000-8000-000000000001",
  sentadilla: "e0000000-0000-4000-8000-000000000002",
  remo: "e0000000-0000-4000-8000-000000000003",
  entA: "ea000000-0000-4000-8000-00000000000a",
  sesA1: "5a000000-0000-4000-8000-000000000001",
  sesA2: "5a000000-0000-4000-8000-000000000002",
  sesA3: "5a000000-0000-4000-8000-000000000003",
  sesA4: "5a000000-0000-4000-8000-000000000004",
  sesB1: "5b000000-0000-4000-8000-000000000001",
  bloqueCardio: "bc000000-0000-4000-8000-000000000001",
  ejFuncional: "ef000000-0000-4000-8000-000000000001",
  bloqueFuncional: "bf000000-0000-4000-8000-000000000001",
};

export function cfgDe(over: Record<string, string> = {}): McpConfig {
  return mcpConfig({ MCP_ENABLED: "true", NEXT_PUBLIC_SITE_URL: SITE, MCP_PILOT_USER_IDS: `${IDS.clientA},${IDS.clientB}`, ...over });
}

function seedEntrenos(w: FakeSupabase) {
  w.table("ejercicios").push(
    { id: F.press, nombre: "Press banca", grupo_muscular: "Pecho" },
    { id: F.sentadilla, nombre: "Sentadilla", grupo_muscular: "Pierna" },
    { id: F.remo, nombre: "Remo con barra", grupo_muscular: "Espalda" }
  );
  w.table("entrenos_antifragil").push({ id: F.entA, user_id: IDS.clientA, nombre: "Torso A" });
  w.table("sesiones").push(
    { id: F.sesA1, user_id: IDS.clientA, entreno_id: F.entA, fecha: "2026-09-01", completada: true, duracion_minutos: 60, rpe: 7, origen: "admin", comentario: "COMENTARIO-PRIVADO-A" },
    { id: F.sesA2, user_id: IDS.clientA, entreno_id: null, fecha: "2026-11-09", completada: true, duracion_minutos: 50, rpe: 8, origen: "usuario", comentario: null },
    { id: F.sesA3, user_id: IDS.clientA, entreno_id: F.entA, fecha: "2026-12-14", completada: true, duracion_minutos: 70, rpe: 8, origen: "admin", comentario: "COMENTARIO-PRIVADO-A" },
    { id: F.sesA4, user_id: IDS.clientA, entreno_id: null, fecha: "2026-12-15", completada: false, duracion_minutos: null, rpe: null, origen: "admin", comentario: null },
    { id: F.sesB1, user_id: IDS.clientB, entreno_id: null, fecha: "2026-12-12", completada: true, duracion_minutos: 40, rpe: 6, origen: "usuario", comentario: "COMENTARIO-PRIVADO-B" }
  );
  const s = (id: string, sesion_id: string, ej: string, n: number, peso: number, reps: number, completada = true) => ({ id, sesion_id, ejercicio_catalogo_id: ej, numero_serie: n, peso, repeticiones: reps, completada });
  w.table("series_realizadas").push(
    s("r1", F.sesA1, F.press, 1, 60, 8),
    s("r2", F.sesA1, F.sentadilla, 1, 100, 5),
    s("r3", F.sesA2, F.press, 1, 65, 6),
    s("r4", F.sesA2, F.press, 2, 72.5, 2, false),
    s("r5", F.sesA2, F.remo, 1, 50, 10),
    s("r6", F.sesA3, F.press, 1, 70, 5),
    s("r7", F.sesA3, F.press, 2, 70, 4),
    s("r8", F.sesA4, F.press, 1, 90, 1),
    s("rb", F.sesB1, F.press, 1, 121.5, 3)
  );
  w.table("bloques_cardio").push({ id: F.bloqueCardio, nombre: "Remo ergómetro", maquina: "remo", modo: "intervalos" });
  w.table("series_cardio_antifragil").push({ id: "c1", sesion_id: F.sesA3, bloque_id: F.bloqueCardio, numero_ronda: 1, watts: 210, calorias_real: 15, distancia_metros_real: 500, calorias_total_real: null, completada: true });
  w.table("bloques_funcional").push({ id: F.bloqueFuncional, nombre: "Finisher", formato: "AMRAP", tiempo_minutos: 8 });
  w.table("ejercicios_funcional").push({ id: F.ejFuncional, tipo: "reps", nombre_ejercicio: "Kettlebell swing", bloque_id: F.bloqueFuncional, ejercicio_id: null });
  w.table("registros_funcional").push({ id: "f1", sesion_id: F.sesA3, ejercicio_funcional_id: F.ejFuncional, kg: 20, reps_real: 30, calorias_real: null, metros_real: null });
  // Lo que el MCP no debe leer nunca.
  w.table("notas_entrenador").push({ id: "n1", cliente_id: IDS.clientA, autor_id: IDS.trainer, texto: "NOTA-PRIVADA-ENTRENADOR" });
  w.table("wellness_entries").push({ id: "w1", user_id: IDS.clientA, dolor: 7, nota: "DOLOR-PRIVADO" });
}

export type McpWorld = { world: FakeSupabase; store: OAuthStore; db: Awaited<ReturnType<typeof createMcpDb>> };

export async function createMcpWorld(): Promise<McpWorld> {
  const world = seedWorld();
  seedEntrenos(world);
  const db = await createMcpDb([IDS.trainer, IDS.clientA, IDS.clientB, IDS.outsider]);
  world.rpcImpl = pgRpc(db);
  return { world, db, store: oauthStore(pgRpc(db)) };
}

export const asClient = (w: FakeSupabase) => w as unknown as SupabaseClient;

const post = (path: string, body: string, ct = "application/x-www-form-urlencoded", headers: Record<string, string> = {}) =>
  new Request(`${SITE}${path}`, { method: "POST", headers: { "content-type": ct, ...headers }, body });
export const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

export async function registrar(cfg: McpConfig, store: OAuthStore, redirect = CLAUDE_CB): Promise<string> {
  const r = await handleRegister(post("/api/oauth/register", JSON.stringify({ client_name: "Asistente de prueba", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }), "application/json"), { cfg, store });
  expect(r.status).toBe(201);
  return (await r.json()).client_id;
}

export async function tokenReq(cfg: McpConfig, store: OAuthStore, p: Record<string, string>, headers: Record<string, string> = {}) {
  const r = await handleToken(post("/api/oauth/token", form(p), "application/x-www-form-urlencoded", headers), { cfg, store });
  return { status: r.status, body: await r.json(), headers: r.headers };
}

/** Recorrido OAuth completo como lo hace un asistente: DCR → consentimiento → código → tokens. */
export async function conectar(cfg: McpConfig, store: OAuthStore, userId: string, redirect = CLAUDE_CB, scope = "entrenos:leer offline_access") {
  const clientId = await registrar(cfg, store, redirect);
  const verifier = newSecret("v");
  const state = newSecret("st");
  const d = await decidirSolicitud(cfg, store, userId, {
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    state,
    scope,
    resource: RESOURCE,
    decision: "aprobar",
  });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  const back = new URL(String(d.body.redirect_url));
  expect(back.searchParams.get("state")).toBe(state);
  expect(back.searchParams.get("iss")).toBe(SITE);
  const t = await tokenReq(cfg, store, { grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: redirect, code_verifier: verifier, client_id: clientId, resource: RESOURCE });
  expect(t.status, JSON.stringify(t.body)).toBe(200);
  return { clientId, access: t.body.access_token as string, refresh: t.body.refresh_token as string };
}
