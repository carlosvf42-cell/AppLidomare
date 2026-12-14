"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { crearEntrenoDirecto, urlLive } from "@/lib/antifragil/inicioRapido";

/**
 * Inicio de sesión desde la ficha del cliente.
 * - Botón azul «Entrenar ahora»: la forma más rápida. Un toque crea un
 *   entreno vacío y abre la sesión en vivo ya empezada; sin elegir ni
 *   confirmar nada.
 * - «Opciones de entrenamiento» (secundario, discreto): repetir la última
 *   sesión, un entreno programado o empezar con el wellness previo. Al
 *   tocar una opción se inicia directamente.
 */

export type OpcionInicio =
  | { kind: "repetir"; sesionId: string; fecha: string; nombre: string | null }
  | { kind: "programado"; entrenoId: string; nombre: string | null; tipo: string }
  | { kind: "wellness" };

type Props = {
  userId: string;
  getToken: () => Promise<string | null>;
  ultimaSesion: { id: string; fecha: string; nombre: string | null } | null;
  programados: Array<{ id: string; nombre: string | null; tipo: string }>;
};

const FONT = "var(--font-ui)";

function fechaCorta(iso: string): string {
  const d = new Date(iso.slice(0, 10) + "T12:00:00");
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" });
}

function etiqueta(o: OpcionInicio): { titulo: string; detalle: string } {
  if (o.kind === "repetir") {
    return {
      titulo: "Repetir el último entrenamiento",
      detalle: `${o.nombre?.trim() || "Sesión"} · ${fechaCorta(o.fecha)}. Mismos ejercicios con sus pesos y reps.`,
    };
  }
  if (o.kind === "programado") {
    return { titulo: o.nombre?.trim() || "Entreno programado", detalle: `Programado${o.tipo ? ` · ${o.tipo}` : ""}` };
  }
  return { titulo: "Empezar con wellness", detalle: "Sesión en blanco, registrando antes sueño, fatiga, estrés, ánimo y dolor." };
}

export default function IniciarSesion({ userId, getToken, ultimaSesion, programados }: Props) {
  const router = useRouter();
  const [opcionesAbiertas, setOpcionesAbiertas] = useState(false);
  const [enviando, setEnviando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const opciones: OpcionInicio[] = [
    ...(ultimaSesion ? [{ kind: "repetir", sesionId: ultimaSesion.id, fecha: ultimaSesion.fecha, nombre: ultimaSesion.nombre } as const] : []),
    ...programados.map((p) => ({ kind: "programado", entrenoId: p.id, nombre: p.nombre, tipo: p.tipo }) as const),
    { kind: "wellness" } as const,
  ];

  async function conToken<T>(fn: (token: string) => Promise<T>): Promise<T> {
    const token = await getToken();
    if (!token) throw new Error("Sesión caducada: vuelve a entrar");
    return fn(token);
  }

  async function ejecutar(clave: string, accion: () => Promise<void>) {
    if (enviando) return;
    setEnviando(clave);
    setError(null);
    try {
      await accion();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error de red");
      setEnviando(null);
    }
  }

  function entrenarAhora() {
    return ejecutar("directo", () =>
      conToken(async (token) => {
        const id = await crearEntrenoDirecto(userId, token);
        router.push(urlLive(userId, id, { directo: true }));
      })
    );
  }

  function iniciarOpcion(o: OpcionInicio, clave: string) {
    return ejecutar(clave, () =>
      conToken(async (token) => {
        if (o.kind === "programado") {
          router.push(urlLive(userId, o.entrenoId));
          return;
        }
        if (o.kind === "repetir") {
          const res = await fetch(`/api/admin/antifragil/${userId}/sesiones/${o.sesionId}/repetir`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
          });
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(j.error ?? `No se pudo preparar la sesión (HTTP ${res.status})`);
          router.push(urlLive(userId, j.entreno_id, { prefill: j.prefill_sesion_id }));
          return;
        }
        const id = await crearEntrenoDirecto(userId, token);
        router.push(urlLive(userId, id));
      })
    );
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={entrenarAhora}
        disabled={!!enviando}
        className="w-full py-4 rounded-2xl text-sm font-semibold tracking-widest uppercase transition-all active:scale-[0.98] text-center disabled:opacity-70"
        style={{
          background: "#2abfbf",
          color: "#000",
          fontFamily: FONT,
          boxShadow: "0 4px 24px rgba(42,191,191,0.4), inset 0 1px 0 rgba(255,255,255,0.25)",
          border: "none",
        }}
      >
        {enviando === "directo" ? "Iniciando…" : "Entrenar ahora"}
      </button>

      <button
        type="button"
        onClick={() => setOpcionesAbiertas((v) => !v)}
        aria-expanded={opcionesAbiertas}
        className="block w-full py-2 text-[10px] font-semibold tracking-widest uppercase text-center"
        style={{ color: "rgba(42,191,191,0.75)", fontFamily: FONT, background: "transparent", border: "none" }}
      >
        Opciones de entrenamiento {opcionesAbiertas ? "▴" : "▾"}
      </button>

      {opcionesAbiertas && (
        <ul className="space-y-2" aria-label="Opciones de entrenamiento">
          {opciones.map((o, i) => {
            const { titulo, detalle } = etiqueta(o);
            const clave = `op-${i}`;
            return (
              <li key={clave}>
                <button
                  type="button"
                  onClick={() => iniciarOpcion(o, clave)}
                  disabled={!!enviando}
                  className="w-full text-left rounded-xl px-3 py-3 active:scale-[0.99] disabled:opacity-60"
                  style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.1)", fontFamily: FONT }}
                >
                  <span className="block text-sm" style={{ color: "rgba(255,255,255,0.92)" }}>
                    {enviando === clave ? "Iniciando…" : titulo}
                  </span>
                  <span className="block mt-0.5" style={{ fontSize: 11, color: "rgba(255,255,255,0.45)", lineHeight: 1.4 }}>{detalle}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {error && <p className="text-xs" style={{ color: "#ff8080", fontFamily: FONT }}>{error}</p>}
    </div>
  );
}
