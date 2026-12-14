"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Inicio de sesión en dos pasos desde la ficha del cliente:
 * 1) elegir qué entrenar (repetir la última sesión, un entreno programado o
 *    en blanco); 2) confirmar. Nada se crea hasta confirmar.
 */

export type OpcionInicio =
  | { kind: "repetir"; sesionId: string; fecha: string; nombre: string | null }
  | { kind: "programado"; entrenoId: string; nombre: string | null; tipo: string }
  | { kind: "vacio" };

type Props = {
  userId: string;
  clienteNombre: string;
  getToken: () => Promise<string | null>;
  ultimaSesion: { id: string; fecha: string; nombre: string | null } | null;
  programados: Array<{ id: string; nombre: string | null; tipo: string }>;
  autoOpen?: boolean;
};

const FONT = "var(--font-ui)";

function fechaCorta(iso: string): string {
  const d = new Date(iso.slice(0, 10) + "T12:00:00");
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" });
}

function etiqueta(o: OpcionInicio): { titulo: string; detalle: string } {
  if (o.kind === "repetir") {
    return {
      titulo: "Repetir la última sesión",
      detalle: `${o.nombre?.trim() || "Sesión"} · ${fechaCorta(o.fecha)}. Misma estructura; pesos y reps anteriores como sugerencia sin marcar.`,
    };
  }
  if (o.kind === "programado") {
    return { titulo: o.nombre?.trim() || "Entreno programado", detalle: `Programado${o.tipo ? ` · ${o.tipo}` : ""}` };
  }
  return { titulo: "Sesión en blanco", detalle: "Añades bloques y ejercicios sobre la marcha." };
}

export default function IniciarSesion({ userId, clienteNombre, getToken, ultimaSesion, programados, autoOpen = false }: Props) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(autoOpen);
  const [eleccion, setEleccion] = useState<OpcionInicio | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (autoOpen) setAbierto(true);
  }, [autoOpen]);

  const opciones: OpcionInicio[] = [
    ...(ultimaSesion ? [{ kind: "repetir", sesionId: ultimaSesion.id, fecha: ultimaSesion.fecha, nombre: ultimaSesion.nombre } as const] : []),
    ...programados.map((p) => ({ kind: "programado", entrenoId: p.id, nombre: p.nombre, tipo: p.tipo }) as const),
    { kind: "vacio" } as const,
  ];

  async function confirmar() {
    if (!eleccion) return;
    setEnviando(true);
    setError(null);
    try {
      const token = await getToken();
      if (!token) throw new Error("Sesión caducada: vuelve a entrar");
      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
      if (eleccion.kind === "programado") {
        router.push(`/admin/antifragil/${userId}/entreno/${eleccion.entrenoId}/live`);
        return;
      }
      if (eleccion.kind === "repetir") {
        const res = await fetch(`/api/admin/antifragil/${userId}/sesiones/${eleccion.sesionId}/repetir`, { method: "POST", headers });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error ?? `No se pudo preparar la sesión (HTTP ${res.status})`);
        router.push(`/admin/antifragil/${userId}/entreno/${j.entreno_id}/live?prefill=${encodeURIComponent(j.prefill_sesion_id)}`);
        return;
      }
      const res = await fetch(`/api/admin/antifragil/${userId}/entrenos`, {
        method: "POST",
        headers,
        body: JSON.stringify({ nombre: null, estado: "programado", bloques: [] }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `No se pudo iniciar el entreno (HTTP ${res.status})`);
      router.push(`/admin/antifragil/${userId}/entreno/${j.id}/live`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error de red");
      setEnviando(false);
    }
  }

  if (!abierto) {
    return (
      <button
        type="button"
        onClick={() => setAbierto(true)}
        className="w-full py-4 rounded-2xl text-sm font-semibold tracking-widest uppercase transition-all active:scale-[0.98] text-center"
        style={{
          background: "#2abfbf",
          color: "#000",
          fontFamily: FONT,
          boxShadow: "0 4px 24px rgba(42,191,191,0.4), inset 0 1px 0 rgba(255,255,255,0.25)",
          border: "none",
        }}
      >
        Entrenar ahora
      </button>
    );
  }

  const paso = eleccion ? 2 : 1;
  return (
    <div
      className="rounded-2xl px-4 py-4 space-y-3"
      role="group"
      aria-label="Iniciar sesión"
      style={{ background: "rgba(42,191,191,0.05)", border: "0.5px solid rgba(42,191,191,0.35)" }}
    >
      <div className="flex items-center justify-between">
        <p style={{ fontSize: 10, letterSpacing: "0.25em", textTransform: "uppercase", color: "rgba(42,191,191,0.8)", fontFamily: FONT }}>
          Paso {paso} de 2 · {paso === 1 ? "Qué entrenar" : "Confirmar"}
        </p>
        <button
          type="button"
          onClick={() => {
            setAbierto(false);
            setEleccion(null);
            setError(null);
          }}
          className="text-[10px] tracking-widest uppercase"
          style={{ color: "rgba(255,255,255,0.5)", fontFamily: FONT }}
        >
          Cerrar
        </button>
      </div>

      {paso === 1 ? (
        <ul className="space-y-2">
          {opciones.map((o, i) => {
            const { titulo, detalle } = etiqueta(o);
            return (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => setEleccion(o)}
                  className="w-full text-left rounded-xl px-3 py-3 active:scale-[0.99]"
                  style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.1)", fontFamily: FONT }}
                >
                  <span className="block text-sm" style={{ color: "rgba(255,255,255,0.92)" }}>{titulo}</span>
                  <span className="block mt-0.5" style={{ fontSize: 11, color: "rgba(255,255,255,0.45)", lineHeight: 1.4 }}>{detalle}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl px-3 py-3" style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.1)" }}>
            <p className="text-sm" style={{ color: "rgba(255,255,255,0.92)", fontFamily: FONT }}>{etiqueta(eleccion!).titulo}</p>
            <p className="mt-0.5" style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", fontFamily: FONT, lineHeight: 1.4 }}>
              Con {clienteNombre}. {etiqueta(eleccion!).detalle}
            </p>
          </div>
          {error && <p className="text-xs" style={{ color: "#ff8080", fontFamily: FONT }}>{error}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setEleccion(null);
                setError(null);
              }}
              disabled={enviando}
              className="flex-1 py-3 rounded-xl text-[11px] font-semibold tracking-widest uppercase disabled:opacity-40"
              style={{ background: "rgba(255,255,255,0.05)", border: "0.5px solid rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.85)", fontFamily: FONT }}
            >
              Atrás
            </button>
            <button
              type="button"
              onClick={confirmar}
              disabled={enviando}
              className="flex-1 py-3 rounded-xl text-[11px] font-semibold tracking-widest uppercase disabled:opacity-50"
              style={{ background: "#2abfbf", color: "#000", fontFamily: FONT }}
            >
              {enviando ? "Preparando…" : "Empezar"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
