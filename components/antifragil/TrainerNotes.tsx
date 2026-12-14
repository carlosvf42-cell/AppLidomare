"use client";

import { useCallback, useEffect, useState } from "react";

/** Notas privadas del entrenador sobre un cliente. El cliente nunca las ve. */

type Nota = { id: string; texto: string; created_at: string };

const FONT = "var(--font-ui)";

export default function TrainerNotes({ userId, getToken }: { userId: string; getToken: () => Promise<string | null> }) {
  const [notas, setNotas] = useState<Nota[]>([]);
  const [estado, setEstado] = useState<"cargando" | "ok" | "no-disponible" | "error">("cargando");
  const [texto, setTexto] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      const token = await getToken();
      const res = await fetch(`/api/admin/antifragil/${userId}/notas`, { headers: { Authorization: `Bearer ${token ?? ""}` } });
      if (res.status === 503) return setEstado("no-disponible");
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return setEstado("error");
      setNotas((j.notas ?? []) as Nota[]);
      setEstado("ok");
    } catch {
      setEstado("error");
    }
  }, [userId, getToken]);

  useEffect(() => {
    let vivo = true;
    (async () => {
      if (vivo) await cargar();
    })();
    return () => {
      vivo = false;
    };
  }, [cargar]);

  async function guardar() {
    const t = texto.trim();
    if (!t) return;
    setGuardando(true);
    setError(null);
    try {
      const token = await getToken();
      const res = await fetch(`/api/admin/antifragil/${userId}/notas`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({ texto: t }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? "No se pudo guardar la nota");
      setTexto("");
      await cargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error de red");
    } finally {
      setGuardando(false);
    }
  }

  async function borrar(id: string) {
    if (!confirm("¿Borrar esta nota?")) return;
    const token = await getToken();
    const res = await fetch(`/api/admin/antifragil/${userId}/notas?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token ?? ""}` },
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      setError(j.error ?? "No se pudo borrar");
      return;
    }
    setNotas((prev) => prev.filter((n) => n.id !== id));
  }

  if (estado === "no-disponible") {
    return (
      <p className="text-xs px-1" style={{ color: "rgba(255,255,255,0.45)", fontFamily: FONT, lineHeight: 1.5 }}>
        Las notas privadas se activan cuando se aplique la migración <code>notas_entrenador</code>.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-[11px] px-1" style={{ color: "rgba(255,255,255,0.4)", fontFamily: FONT }}>
        Solo las ve el equipo de entrenadores. El cliente no tiene acceso.
      </p>
      <div className="rounded-2xl px-3 py-3 space-y-2" style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.08)" }}>
        <label htmlFor="nota-nueva" className="sr-only">Nueva nota</label>
        <textarea
          id="nota-nueva"
          value={texto}
          onChange={(e) => setTexto(e.target.value.slice(0, 4000))}
          rows={3}
          placeholder="Molestias, objetivos, preferencias…"
          className="w-full bg-[#111] border border-[#1e1e1e] rounded-lg px-3 py-2 text-[#f0f0f0] placeholder-[#444] text-xs outline-none focus:border-[#2abfbf] resize-none"
        />
        {error && <p className="text-xs" style={{ color: "#ff8080", fontFamily: FONT }}>{error}</p>}
        <button
          type="button"
          onClick={guardar}
          disabled={guardando || !texto.trim()}
          className="w-full py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase disabled:opacity-40"
          style={{ background: "rgba(42,191,191,0.12)", border: "0.5px solid rgba(42,191,191,0.35)", color: "#2abfbf", fontFamily: FONT }}
        >
          {guardando ? "Guardando…" : "Añadir nota"}
        </button>
      </div>
      {estado === "cargando" && <p className="text-xs px-1" style={{ color: "rgba(255,255,255,0.4)", fontFamily: FONT }}>Cargando…</p>}
      {estado === "error" && (
        <p className="text-xs px-1" style={{ color: "#ffb080", fontFamily: FONT }}>
          No se pudieron cargar las notas. <button type="button" className="underline" onClick={() => void cargar()}>Reintentar</button>
        </p>
      )}
      {estado === "ok" && notas.length === 0 && (
        <p className="text-xs px-1" style={{ color: "rgba(255,255,255,0.35)", fontFamily: FONT }}>Sin notas todavía.</p>
      )}
      <ul className="space-y-2">
        {notas.map((n) => (
          <li key={n.id} className="rounded-xl px-3 py-2.5" style={{ background: "rgba(255,200,80,0.05)", border: "0.5px solid rgba(255,200,80,0.18)" }}>
            <p style={{ fontSize: 12, color: "rgba(255,255,255,0.85)", fontFamily: FONT, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{n.texto}</p>
            <div className="flex items-center justify-between mt-1.5">
              <span style={{ fontSize: 10, color: "rgba(255,255,255,0.35)", fontFamily: FONT }}>
                {new Date(n.created_at).toLocaleString("es-ES", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}
              </span>
              <button type="button" onClick={() => borrar(n.id)} className="text-[10px] tracking-widest uppercase" style={{ color: "rgba(255,128,128,0.75)", fontFamily: FONT }}>
                Borrar
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
