import { describe, expect, it } from "vitest";
import { ACTIVE_WINDOW_MS, selectActiveSessions, type SessionCandidate, type WorkoutState } from "@/lib/antifragil/activeSessions";
const now = Date.parse("2026-12-14T12:00:00Z");
const row = (id: string, user_id: string, entreno_id: string, ago: number, completada = false): SessionCandidate => ({ id, user_id, entreno_id, created_at: new Date(now - ago).toISOString(), completada });
const workouts: WorkoutState[] = [{ id: "w1", user_id: "a", estado: "programado" }, { id: "w2", user_id: "a", estado: "completado" }, { id: "w3", user_id: "b", estado: "programado" }];
describe("indicador de sesiones activas", () => {
  it("una pendiente antigua no impide entrenar", () => {
    expect(selectActiveSessions([row("old","a","w1",ACTIVE_WINDOW_MS+1)],workouts,now).size).toBe(0);
  });
  it("un entreno cerrado no reaparece aunque quede una fila pendiente", () => {
    expect(selectActiveSessions([row("pending","a","w2",1000)],workouts,now).size).toBe(0);
  });
  it("una sesión guardada posterior desplaza una pendiente anterior", () => {
    expect(selectActiveSessions([row("old","a","w1",60000),row("saved","a","w2",1000,true)],workouts,now).size).toBe(0);
  });
  it("un entreno reciente real se muestra sin mezclar clientes", () => {
    const result = selectActiveSessions([row("saved","a","w2",60000,true),row("open","a","w1",1000),row("other","b","w3",2000)],workouts,now);
    expect(result.get("a")?.sesion_id).toBe("open");
    expect(result.get("b")?.sesion_id).toBe("other");
  });
  it("no muestra pendientes de un entrenamiento de otro cliente", () => {
    expect(selectActiveSessions([row("bad","a","w3",1000)],workouts,now).size).toBe(0);
  });
  it("no resucita un entrenamiento con sesión guardada aunque figure programado", () => {
    expect(selectActiveSessions([row("saved","a","w1",60000,true),row("pending","a","w1",1000)],workouts,now).size).toBe(0);
  });
  it("tolera unos minutos de desfase de reloj entre base de datos y servidor", () => {
    expect(selectActiveSessions([row("skew","b","w3",-60_000)],workouts,now).get("b")?.sesion_id).toBe("skew");
    expect(selectActiveSessions([row("futuro","b","w3",-60 * 60_000)],workouts,now).size).toBe(0);
  });
});
