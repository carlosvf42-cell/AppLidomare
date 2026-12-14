"use client";

import { useEffect, useMemo, useState } from "react";
import { createBrowserClient } from "@supabase/ssr";

/**
 * Perfil → asistentes de IA conectados (grants OAuth) y botón para
 * desconectarlos. Oculto si el MCP está desactivado.
 */
type Grant = { client: { id: string; name: string }; granted_at: string };
const FONT = "var(--font-ui)";

export default function ConexionesAsistentes() {
  const supabase = useMemo(() => createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!), []);
  const [visible, setVisible] = useState(false);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    (async () => {
      const { data: s } = await supabase.auth.getSession();
      if (!s.session) return;
      const r = await fetch("/api/oauth/estado", { headers: { Authorization: `Bearer ${s.session.access_token}` } });
      const j = await r.json().catch(() => ({}));
      if (!vivo || !j.enabled) return;
      setVisible(true);
      const { data, error: e } = await supabase.auth.oauth.listGrants();
      if (!vivo) return;
      if (e) setError("No se pudieron cargar las conexiones");
      else setGrants((data ?? []) as Grant[]);
    })();
    return () => {
      vivo = false;
    };
  }, [supabase]);

  async function desconectar(g: Grant) {
    if (!confirm(`¿Desconectar «${g.client.name}»? Dejará de poder leer tus datos.`)) return;
    const { error: e } = await supabase.auth.oauth.revokeGrant({ clientId: g.client.id });
    if (e) return setError("No se pudo desconectar. Inténtalo de nuevo.");
    setGrants((prev) => prev.filter((x) => x.client.id !== g.client.id));
  }

  if (!visible) return null;
  return (
    <div className="rounded-2xl px-4 py-4 space-y-3" style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.08)" }}>
      <p style={{ fontSize: 10, letterSpacing: "0.25em", textTransform: "uppercase", color: "rgba(42,191,191,0.7)", fontFamily: FONT }}>Asistentes conectados</p>
      {error && <p className="text-xs" style={{ color: "#ff8080", fontFamily: FONT }}>{error}</p>}
      {grants.length === 0 ? (
        <p className="text-xs" style={{ color: "rgba(255,255,255,0.5)", fontFamily: FONT }}>Ningún asistente tiene acceso a tus datos.</p>
      ) : (
        <ul className="space-y-2">
          {grants.map((g) => (
            <li key={g.client.id} className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm truncate" style={{ color: "rgba(255,255,255,0.9)", fontFamily: FONT }}>{g.client.name}</p>
                <p style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", fontFamily: FONT }}>Solo lectura · desde {new Date(g.granted_at).toLocaleDateString("es-ES")}</p>
              </div>
              <button type="button" onClick={() => desconectar(g)} className="shrink-0 px-3 py-2 rounded-xl text-[10px] font-semibold tracking-widest uppercase" style={{ background: "rgba(255,128,128,0.06)", border: "0.5px solid rgba(255,128,128,0.3)", color: "rgba(255,128,128,0.85)", fontFamily: FONT }}>
                Desconectar
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
