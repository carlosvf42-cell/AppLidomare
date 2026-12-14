/**
 * "Duplicar sesión anterior": convierte las series guardadas de una sesión
 * (por ejercicio de catálogo) en filas de la nueva sesión en vivo.
 * Como en la pantalla en vivo original (sin selector de serie hecha), cada
 * fila visible cuenta como hecha: el entrenador ajusta pesos/reps y borra
 * con ✕ las series que no se hagan. No toca ejercicios que ya tengan series.
 */

export type PrevSerie = { numero_serie: number; peso: number | null; repeticiones: number | null };
export type SuggestedSerie = { numero_serie: number; peso: number | null; repeticiones: number | null; completada: true };
type BlockLike = { kind: string; ejercicios?: Array<{ id?: string | null; ejercicio_id?: string | null }> };

export function seedSuggestions(
  blocks: BlockLike[],
  porEjercicio: Record<string, PrevSerie[]>,
  existing: Record<string, unknown[]> = {}
): { seeded: Record<string, SuggestedSerie[]>; count: number } {
  const seeded: Record<string, SuggestedSerie[]> = {};
  const usados = new Set<string>();
  let count = 0;
  for (const b of blocks) {
    if (b.kind !== "fuerza") continue;
    for (const ej of b.ejercicios ?? []) {
      if (!ej.id || !ej.ejercicio_id || seeded[ej.id] || (existing[ej.id]?.length ?? 0) > 0) continue;
      // El mismo ejercicio de catálogo repetido en dos bloques: solo el primero.
      if (usados.has(ej.ejercicio_id)) continue;
      const src = porEjercicio[ej.ejercicio_id];
      if (!Array.isArray(src) || src.length === 0) continue;
      usados.add(ej.ejercicio_id);
      seeded[ej.id] = [...src]
        .sort((a, c) => a.numero_serie - c.numero_serie)
        .map((r, i) => ({ numero_serie: i + 1, peso: r.peso ?? null, repeticiones: r.repeticiones ?? null, completada: true as const }));
      count += src.length;
    }
  }
  return { seeded, count };
}
