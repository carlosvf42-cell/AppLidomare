import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLiveDraft, discardLiveDraft, isLiveDiscarded, loadLiveActive, loadLiveDraft, saveLiveDraft, type LiveDraft } from "@/lib/liveDraft";
import { seedSuggestions } from "@/lib/antifragil/prefill";

class MemoryStorage {
  private m = new Map<string, string>();
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";

function draft(over: Partial<LiveDraft> = {}): LiveDraft {
  return {
    userId: A, entrenoId: "ent-1", sesionId: "ses-1", wellnessEntryId: null, startedAt: Date.now(), phase: "training",
    seriesByEjercicio: { "ef-1": [{ numero_serie: 1, peso: 60, repeticiones: 8, completada: true }] },
    rondasByBlock: {}, registrosByBlock: {}, rpe: null, comentario: "", duracionStr: "", updatedAt: Date.now(), ...over,
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("window", { dispatchEvent: () => true });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("descartar un entreno sin terminar (local)", () => {
  it("borra el borrador y la sesión deja de anunciarse como activa", () => {
    saveLiveDraft(draft(), "Torso");
    discardLiveDraft("ent-1", "ses-1");
    expect(loadLiveDraft("ent-1", A)).toBeNull();
    expect(loadLiveActive()).toBeNull();
    expect(isLiveDiscarded("ses-1")).toBe(true);
  });
  it("una pestaña que siga abierta no puede resucitarla al autoguardar", () => {
    discardLiveDraft("ent-1", "ses-1");
    saveLiveDraft(draft({ updatedAt: Date.now() + 1000 }), "Torso");
    expect(loadLiveDraft("ent-1", A)).toBeNull();
    expect(loadLiveActive()).toBeNull();
  });
  it("no afecta a otras sesiones ni a otros entrenos", () => {
    saveLiveDraft(draft({ entrenoId: "ent-2", sesionId: "ses-2" }), null);
    discardLiveDraft("ent-1", "ses-1");
    expect(loadLiveDraft("ent-2", A)?.sesionId).toBe("ses-2");
    saveLiveDraft(draft({ sesionId: "ses-3" }), null);
    expect(loadLiveDraft("ent-1", A)?.sesionId).toBe("ses-3");
  });
  it("un borrador antiguo de la sesión descartada ya guardado en el dispositivo tampoco se restaura", () => {
    saveLiveDraft(draft(), null);
    // Otra pestaña marca el descarte sin pasar por clearLiveDraft de esta.
    localStorage.setItem("lidomare-live-descartadas", JSON.stringify({ "ses-1": Date.now() }));
    expect(loadLiveDraft("ent-1", A)).toBeNull();
  });
});

describe("borrador de la sesión en vivo (autoguardado)", () => {
  it("cerrar y reabrir: se recupera lo marcado y la sesión activa", () => {
    saveLiveDraft(draft(), "Torso");
    const d = loadLiveDraft("ent-1", A);
    expect(d?.sesionId).toBe("ses-1");
    expect(d?.seriesByEjercicio["ef-1"]).toHaveLength(1);
    expect(loadLiveActive()).toMatchObject({ userId: A, entrenoId: "ent-1", nombre: "Torso" });
  });
  it("no devuelve el borrador de otro cliente (y no lo borra)", () => {
    saveLiveDraft(draft(), null);
    expect(loadLiveDraft("ent-1", B)).toBeNull();
    expect(loadLiveDraft("ent-1", A)).not.toBeNull();
  });
  it("los borradores están aislados por entreno", () => {
    saveLiveDraft(draft(), null);
    saveLiveDraft(draft({ entrenoId: "ent-2", sesionId: "ses-2", userId: B }), null);
    expect(loadLiveDraft("ent-1", A)?.sesionId).toBe("ses-1");
    expect(loadLiveDraft("ent-2", B)?.sesionId).toBe("ses-2");
    clearLiveDraft("ent-2");
    expect(loadLiveDraft("ent-2", B)).toBeNull();
    expect(loadLiveDraft("ent-1", A)).not.toBeNull();
  });
  it("caduca a las 24 h (sesión incompleta abandonada)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    saveLiveDraft(draft(), null);
    vi.setSystemTime(new Date("2026-12-02T10:00:01Z"));
    expect(loadLiveDraft("ent-1", A)).toBeNull();
    expect(loadLiveActive()).toBeNull();
  });
  it("borrador corrupto o de otro entreno → se ignora", () => {
    localStorage.setItem("lidomare-live-draft:ent-9", "{no json");
    expect(loadLiveDraft("ent-9")).toBeNull();
    localStorage.setItem("lidomare-live-draft:ent-8", JSON.stringify(draft({ entrenoId: "ent-1" })));
    expect(loadLiveDraft("ent-8")).toBeNull();
  });
  it("guardar con éxito limpia el borrador", () => {
    saveLiveDraft(draft(), null);
    clearLiveDraft("ent-1");
    expect(loadLiveDraft("ent-1", A)).toBeNull();
    expect(loadLiveActive()).toBeNull();
  });
});

describe("duplicar sesión anterior (sugerencias)", () => {
  const blocks = [
    { kind: "fuerza", ejercicios: [{ id: "ef-press", ejercicio_id: "cat-press" }, { id: "ef-remo", ejercicio_id: "cat-remo" }, { id: "ef-libre", ejercicio_id: null }] },
    { kind: "cardio" },
    { kind: "fuerza", ejercicios: [{ id: "ef-press-2", ejercicio_id: "cat-press" }] },
  ];
  const prev = {
    "cat-press": [
      { numero_serie: 2, peso: 62.5, repeticiones: 6 },
      { numero_serie: 1, peso: 60, repeticiones: 8 },
    ],
  };
  it("precarga pesos/reps como filas hechas (sin selector, como antes de 2.0), en orden, sin inventar ejercicios", () => {
    const { seeded, count } = seedSuggestions(blocks, prev);
    expect(count).toBe(2);
    expect(Object.keys(seeded)).toEqual(["ef-press"]);
    expect(seeded["ef-press"]).toEqual([
      { numero_serie: 1, peso: 60, repeticiones: 8, completada: true },
      { numero_serie: 2, peso: 62.5, repeticiones: 6, completada: true },
    ]);
  });
  it("no pisa ejercicios que ya tienen series (p. ej. un borrador restaurado)", () => {
    const { seeded } = seedSuggestions(blocks, prev, { "ef-press": [{}] });
    expect(seeded["ef-press"]).toBeUndefined();
  });
  it("sesión anterior vacía → nada", () => {
    expect(seedSuggestions(blocks, {})).toEqual({ seeded: {}, count: 0 });
  });
});
