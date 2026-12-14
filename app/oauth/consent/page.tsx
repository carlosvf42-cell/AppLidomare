"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";

/**
 * Pantalla de consentimiento del servidor OAuth 2.1 de Supabase
 * (authorization_url_path = /oauth/consent). Solo permite aprobar si el MCP
 * está activo y el usuario tiene acceso habilitado para ese cliente.
 * Sin sesión, el proxy envía a /login?next=… y se vuelve aquí.
 */

const FONT = "var(--font-ui)";
type Detalle = { authorization_id: string; client: { id: string; name: string; uri: string }; scope: string; redirect_uri: string };
type Estado =
  | { k: "cargando" }
  | { k: "error"; msg: string }
  | { k: "no-permitido"; cliente: string | null }
  | { k: "pedir"; d: Detalle }
  | { k: "enviando" };

function Consent() {
  const sp = useSearchParams();
  const authorizationId = sp.get("authorization_id") ?? "";
  const supabase = useMemo(() => createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!), []);
  const [estado, setEstado] = useState<Estado>({ k: "cargando" });

  useEffect(() => {
    let vivo = true;
    (async () => {
      if (!/^[A-Za-z0-9_-]{1,200}$/.test(authorizationId)) return setEstado({ k: "error", msg: "Solicitud de autorización no válida." });
      const { data: s } = await supabase.auth.getSession();
      if (!s.session) return setEstado({ k: "error", msg: "Inicia sesión para continuar." });
      const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
      if (!vivo) return;
      if (error || !data) return setEstado({ k: "error", msg: "La solicitud ha caducado o no existe. Vuelve a iniciar la conexión desde la aplicación." });
      if (!("authorization_id" in data)) {
        // Consentimiento previo: Supabase ya emite el código. El acceso real
        // sigue sujeto a mcp_access en la base de datos.
        window.location.href = data.redirect_url;
        return;
      }
      const r = await fetch(`/api/oauth/acceso?client_id=${encodeURIComponent(data.client.id)}`, { headers: { Authorization: `Bearer ${s.session.access_token}` } });
      const j = await r.json().catch(() => ({}));
      if (!vivo) return;
      if (!r.ok || !j.allowed) return setEstado({ k: "no-permitido", cliente: data.client.name ?? null });
      setEstado({ k: "pedir", d: data as Detalle });
    })().catch(() => vivo && setEstado({ k: "error", msg: "No se pudo cargar la solicitud." }));
    return () => {
      vivo = false;
    };
  }, [authorizationId, supabase]);

  async function decidir(aprobar: boolean) {
    setEstado({ k: "enviando" });
    const fn = aprobar ? supabase.auth.oauth.approveAuthorization : supabase.auth.oauth.denyAuthorization;
    const { data, error } = await fn.call(supabase.auth.oauth, authorizationId, { skipBrowserRedirect: true });
    if (error || !data?.redirect_url) return setEstado({ k: "error", msg: "No se pudo completar. Vuelve a intentarlo desde la aplicación." });
    window.location.href = data.redirect_url;
  }

  async function denegarSinPermiso() {
    const { data } = await supabase.auth.oauth.denyAuthorization(authorizationId, { skipBrowserRedirect: true });
    if (data?.redirect_url) window.location.href = data.redirect_url;
    else setEstado({ k: "error", msg: "Solicitud cancelada." });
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
              {estado.cliente ? `«${estado.cliente}»` : "Esta aplicación"} no está habilitada para tu cuenta. Si crees que es un error, habla con tu entrenador.
            </p>
            <button type="button" onClick={denegarSinPermiso} className="w-full py-3 rounded-xl text-[11px] font-semibold tracking-widest uppercase" style={{ background: "rgba(255,255,255,0.05)", border: "0.5px solid rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.85)", fontFamily: FONT }}>
              Volver
            </button>
          </>
        ) : (
          <>
            <h1 style={{ fontFamily: "var(--font-serif)", fontSize: "1.5rem", color: "rgba(255,255,255,0.95)", lineHeight: 1.2 }}>{estado.d.client.name}</h1>
            <p className="text-sm" style={{ color: "rgba(255,255,255,0.75)", fontFamily: FONT, lineHeight: 1.5 }}>
              quiere <strong>leer</strong> tus sesiones de entrenamiento y estadísticas (récords, volumen y progreso).
            </p>
            <ul className="text-xs space-y-1" style={{ color: "rgba(255,255,255,0.55)", fontFamily: FONT, lineHeight: 1.5 }}>
              <li>· No podrá modificar ni borrar nada.</li>
              <li>· No verá notas de tu entrenador, datos de salud ni a otras personas.</li>
              <li>· Puedes pedir que se revoque en cualquier momento.</li>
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
