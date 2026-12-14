/**
 * Acciones del entrenador compartidas por el panel y la ficha del cliente:
 * - "Entrenar": crea un entreno vacío y entra DIRECTAMENTE en la sesión en
 *   vivo (sin elegir opciones ni confirmar). `?directo=1` hace que la
 *   pantalla en vivo empiece la sesión sin la pregunta previa de wellness.
 * - "Descartar": elimina en servidor la sesión sin terminar y, en este
 *   dispositivo, su borrador. No inicia nada nuevo ni toca sesiones guardadas.
 */
import { discardLiveDraft } from "@/lib/liveDraft";

export function urlLive(userId: string, entrenoId: string, opts: { directo?: boolean; prefill?: string } = {}): string {
  const qs = new URLSearchParams();
  if (opts.directo) qs.set("directo", "1");
  if (opts.prefill) qs.set("prefill", opts.prefill);
  const q = qs.toString();
  return `/admin/antifragil/${userId}/entreno/${entrenoId}/live${q ? `?${q}` : ""}`;
}

export async function crearEntrenoDirecto(userId: string, token: string): Promise<string> {
  const res = await fetch(`/api/admin/antifragil/${userId}/entrenos`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ nombre: null, estado: "programado", bloques: [] }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || typeof j?.id !== "string") throw new Error(j?.error ?? `No se pudo iniciar el entreno (HTTP ${res.status})`);
  return j.id;
}

export const CONFIRMAR_DESCARTE =
  "¿Descartar el entrenamiento sin terminar?\n\nLo registrado en él no se guardará. Los entrenamientos ya guardados no se tocan.";

export async function descartarEntreno(
  userId: string,
  sesion: { sesionId: string; entrenoId: string },
  token: string
): Promise<void> {
  const res = await fetch(`/api/admin/antifragil/${userId}/sesiones/${sesion.sesionId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  // 404: ya no existía en el servidor; igualmente se limpia este dispositivo.
  if (!res.ok && res.status !== 404) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j?.error ?? `No se pudo descartar (HTTP ${res.status})`);
  }
  discardLiveDraft(sesion.entrenoId, sesion.sesionId);
}
