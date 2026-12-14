"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";

/**
 * Pantalla de consentimiento del servidor OAuth 2.1 de Supabase
 * (authorization_url_path = /oauth/consent). La decisión se toma en el
 * servidor (/api/oauth/acceso y /api/oauth/autorizar): aquí solo se pinta.
 * Sin sesión, el proxy envía a /login?next=… y se vuelve aquí.
 */

const FONT = "var(--font-ui)";
type Detalle = { cliente: string; redirect_uri: string; scope: string };
type Estado =
  | { k: "cargando" }
  | { k: "error"; msg: string }
  | { k: "no-permitido"; cliente: string | null; motivo: string }
  | { k: "pedir"; d: Detalle }
  | { k: "enviando" };

function Consent() {
  const sp = useSearchParams();
  const authorizationId = sp.get("authorization_id") ?? "";
  const supabase = useMemo(() => createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!), []);
  const [estado, setEstado] = useState<Estado>({ k: "cargando" });

  async function token() {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }

  useEffect(() => {
    let vivo = true;
    (async () => {
      if (!/^[A-Za-z0-9_-]{1,200}$/.test(authorizationId)) return setEstado({ k: "error", msg: "Solicitud de autorización no válida." });
      const t = await token();
      if (!t) return setEstado({ k: "error", msg: "Inicia sesión para continuar." });
      const r = await fetch(`/api/oauth/acceso?authorization_id=${encodeURIComponent(authorizationId)}`, { headers: { Authorization: `Bearer ${t}` } });
      const j = await r.json().catch(() => ({}));
      if (!vivo) return;
      if (!r.ok) return setEstado({ k: "error", msg: j.error ?? "La solicitud ha caducado o no existe. Vuelve a iniciar la conexión desde el asistente." });
      if (j.estado === "redirigir" && typeof j.redirect_url === "string") {
        window.location.href = j.redirect_url;
        return;
      }
      if (j.estado === "pedir") return setEstado({ k: "pedir", d: { cliente: j.cliente, redirect_uri: j.redirect_uri, scope: j.scope } });
      setEstado({ k: "no-permitido", cliente: j.cliente ?? null, motivo: j.motivo ?? "" });
    })().catch(() => vivo && setEstado({ k: "error", msg: "No se pudo cargar la solicitud." }));
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authorizationId, supabase]);

  async function decidir(aprobar: boolean) {
    setEstado({ k: "enviando" });
    const t = await token();
    const r = await fetch("/api/oauth/autorizar", {
      method: "POST",
      headers: { Authorization: `Bearer ${t ?? ""}`, "Content-Type": "application/json" },
      body: JSON.stringify({ authorization_id: authorizationId, decision: aprobar ? "aprobar" : "denegar" }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok || typeof j.redirect_url !== "string") return setEstado({ k: "error", msg: j.error ?? "No se pudo completar. Vuelve a intentarlo desde el asistente." });
    window.location.href = j.redirect_url;
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-5" style={{ background: "#080808" }}>
      <div className="w-full max-w-[400px] rounded-2xl px-5 py-6 space-y-4" style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.08)" }}>
        <p style={{ fontSize: 10, letterSpacing: "0.25em", textTransform: "uppercase", color: "rgba(42,191,191,0.7)", fontFamily: FONT }}>Autorizar acceso</p>
        {estado.k === "cargando" || estado.k === "enviando" ? (
          <div className="flex justify-center py-6"><div className="w-5 h-5 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" /></div>
        ) : estado.k === "error" ? (
          <p className="text-sm" style={{ color: "rgba(255,255,255,0.75)", fontFamily: FONT, lineHeight: 1.5 }}>{estado.msg}</p>
        ) : estado.k === "no-permitido" ? (
          <>
            <p className="text-sm" style={{ color: "rgba(255,255,255,0.8)", fontFamily: FONT, lineHeight: 1.5 }}>
              {estado.cliente ? `«${estado.cliente}»` : "Esta aplicación"} no se puede conectar: {estado.motivo || "no está habilitada para tu cuenta."} Si crees que es un error, habla con tu entrenador.
            </p>
            <button type="button" onClick={() => decidir(false)} className="w-full py-3 rounded-xl text-[11px] font-semibold tracking-widest uppercase" style={{ background: "rgba(255,255,255,0.05)", border: "0.5px solid rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.85)", fontFamily: FONT }}>
              Volver
            </button>
          </>
        ) : (
          <>
            <h1 style={{ fontFamily: "var(--font-serif)", fontSize: "1.5rem", color: "rgba(255,255,255,0.95)", lineHeight: 1.2 }}>{estado.d.cliente}</h1>
            <p className="text-sm" style={{ color: "rgba(255,255,255,0.75)", fontFamily: FONT, lineHeight: 1.5 }}>
              quiere <strong>leer</strong> tus sesiones de entrenamiento y estadísticas (récords, volumen y progreso).
            </p>
            <ul className="text-xs space-y-1" style={{ color: "rgba(255,255,255,0.55)", fontFamily: FONT, lineHeight: 1.5 }}>
              <li>· No podrá modificar ni borrar nada.</li>
              <li>· No verá notas de tu entrenador, datos de salud ni a otras personas.</li>
              <li>· Puedes desconectarlo cuando quieras desde tu perfil.</li>
            </ul>
            <p className="text-[11px]" style={{ color: "rgba(255,255,255,0.35)", fontFamily: FONT, wordBreak: "break-all" }}>Volverás a: {estado.d.redirect_uri}</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => decidir(false)} className="flex-1 py-3 rounded-xl text-[11px] font-semibold tracking-widest uppercase" style={{ background: "rgba(255,255,255,0.05)", border: "0.5px solid rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.85)", fontFamily: FONT }}>
                Denegar
              </button>
              <button type="button" onClick={() => decidir(true)} className="flex-1 py-3 rounded-xl text-[11px] font-semibold tracking-widest uppercase" style={{ background: "#2abfbf", color: "#000", fontFamily: FONT }}>
                Permitir
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function ConsentPage() {
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ background: "#080808" }} />}>
      <Consent />
    </Suspense>
  );
}
