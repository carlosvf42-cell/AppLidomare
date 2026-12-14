import type { SupabaseClient } from "@supabase/supabase-js";
import type { AllowedIds } from "@/lib/antifragil/sessionPayload";

/** Ids que pertenecen a un entreno (leídos en servidor). */
export async function loadEntrenoIds(db: SupabaseClient, entrenoId: string): Promise<AllowedIds> {
  const [bf, bc, bfn] = await Promise.all([
    db.from("bloques_fuerza").select("id").eq("entreno_id", entrenoId),
    db.from("bloques_cardio").select("id").eq("entreno_id", entrenoId),
    db.from("bloques_funcional").select("id").eq("entreno_id", entrenoId),
  ]);
  if (bf.error || bc.error || bfn.error) throw new Error("lectura de bloques");
  const fuerzaBloques = ((bf.data ?? []) as Array<{ id: string }>).map((r) => r.id);
  const funcBloques = ((bfn.data ?? []) as Array<{ id: string }>).map((r) => r.id);

  const fuerza = new Map<string, string | null>();
  if (fuerzaBloques.length) {
    const { data, error } = await db.from("ejercicios_fuerza").select("id, ejercicio_id").in("bloque_id", fuerzaBloques);
    if (error) throw new Error("lectura de ejercicios");
    for (const r of (data ?? []) as Array<{ id: string; ejercicio_id: string | null }>) fuerza.set(r.id, r.ejercicio_id);
  }
  const funcional = new Set<string>();
  if (funcBloques.length) {
    const { data, error } = await db.from("ejercicios_funcional").select("id").in("bloque_id", funcBloques);
    if (error) throw new Error("lectura de ejercicios funcionales");
    for (const r of (data ?? []) as Array<{ id: string }>) funcional.add(r.id);
  }
  return { fuerza, cardioBloques: new Set(((bc.data ?? []) as Array<{ id: string }>).map((r) => r.id)), funcional };
}
