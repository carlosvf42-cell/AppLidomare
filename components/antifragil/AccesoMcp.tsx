"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Ficha del cliente → acceso de su asistente de IA (MCP, solo lectura).
 * Oculto si el MCP está desactivado y no hay nada que revocar.
 */
type Acceso = { existe: boolean; vigente: boolean; expira_en: string | null; revocado_en: string | null; conexiones_activas: number };
type Estado = { mcp_activo: boolean; en_piloto: boolean; acceso: Acceso | null; vigente: boolean } | null;

const FONT = "var(--font-ui)";
const fecha = (iso: string) => new Date(iso).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });

export default function AccesoMcp({ userId, getToken }: { userId: string; getToken: () => Promise<string | null> }) {
  const [estado, setEstado] = useState<Estado>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const llamar = useCallback(
    async (method: "GET" | "POST" | "DELETE", body?: unknown) => {
      const token = await getToken();
      const res = await fetch(`/api/admin/antifragil/${userId}/mcp-acceso`, {
        method,
        headers: { Authorization: `Bearer ${token ?? ""}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 503) return setEstado(null);
      if (!res.ok) return setError(j.error ?? "No se pudo completar");
      setError(null);
      setEstado(j as Estado);
    },
    [userId, getToken]
  );

  useEffect(() => {
    void llamar("GET");
  }, [llamar]);

  // Fuera del piloto no se muestra nada (salvo que haya algo que revocar).
  if (!estado || (!estado.en_piloto && !estado.vigente)) return null;

  async function accion(fn: () => Promise<void>) {
    setOcupado(true);
    await fn();
    setOcupado(false);
  }

  return (
    <section>
      <p className="mb-3 px-1" style={{ fontSize: 10, letterSpacing: "0.25em", textTransform: "uppercase", color: "rgba(42,191,191,0.7)", fontFamily: FONT }}>
        Asistente de IA (solo lectura)
      </p>
      <div className="rounded-2xl px-4 py-4 space-y-3" style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.08)" }}>
        <p className="text-xs" style={{ color: "rgba(255,255,255,0.7)", fontFamily: FONT, lineHeight: 1.5 }}>
          {estado.vigente
            ? `Puede conectar ChatGPT o Claude para consultar sus entrenamientos${estado.acceso?.expira_en ? ` hasta el ${fecha(estado.acceso.expira_en)}` : ""}. Asistentes conectados: ${estado.acceso?.conexiones_activas ?? 0}.`
            : estado.acceso?.revocado_en
            ? `Acceso revocado el ${fecha(estado.acceso.revocado_en)}.`
            : "Sin acceso. Al habilitarlo verá «Conectar con IA» en su perfil y podrá consultar (no modificar) sus entrenamientos desde su asistente."}
        </p>
        {error && <p className="text-xs" style={{ color: "#ff8080", fontFamily: FONT }}>{error}</p>}
        <div className="flex gap-2">
          {estado.mcp_activo && estado.en_piloto && (
            <button
              type="button"
              disabled={ocupado}
              onClick={() => {
                if (confirm("¿Habilitar el acceso de solo lectura durante 90 días?")) void accion(() => llamar("POST", { dias: 90 }));
              }}
              className="flex-1 py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase disabled:opacity-40"
              style={{ background: "rgba(42,191,191,0.12)", border: "0.5px solid rgba(42,191,191,0.35)", color: "#2abfbf", fontFamily: FONT }}
            >
              {estado.vigente ? "Renovar 90 días" : "Habilitar 90 días"}
            </button>
          )}
          {estado.vigente && (
            <button
              type="button"
              disabled={ocupado}
              onClick={() => {
                if (confirm("¿Revocar el acceso ahora? Se desconectan todos sus asistentes de inmediato.")) void accion(() => llamar("DELETE"));
              }}
              className="flex-1 py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase disabled:opacity-40"
              style={{ background: "rgba(255,128,128,0.06)", border: "0.5px solid rgba(255,128,128,0.3)", color: "rgba(255,128,128,0.85)", fontFamily: FONT }}
            >
              Revocar ya
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
