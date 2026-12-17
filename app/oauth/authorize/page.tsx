"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";

/**
 * Autorización OAuth de un asistente (Claude, ChatGPT) para leer los
 * entrenamientos del usuario. Sin sesión, el proxy envía a /login?next=… y
 * se vuelve aquí. Todo se valida en el servidor (/api/oauth/solicitud y
 * /api/oauth/autorizar); esta página solo pinta y pide la decisión.
 */

const FONT = "var(--font-ui)";
const PARAMS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "scope", "resource"];

type Estado =
  | { k: "cargando" }
  | { k: "error"; msg: string }
  | { k: "no-permitido"; asistente: string; motivo: string; volver: string }
  | { k: "pedir"; asistente: string; retorno: string; importa: boolean; opcionImportar: boolean }
  | { k: "enviando" };

function Autorizar() {
  const sp = useSearchParams();
  const params = useMemo(() => {
    const o: Record<string, string> = {};
    for (const k of PARAMS) {
      const v = sp.get(k);
      if (v !== null) o[k] = v;
    }
    return o;
  }, [sp]);
  const supabase = useMemo(() => createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!), []);
  const [incluirImportacion, setIncluirImportacion] = useState(false);
  const [estado, setEstado] = useState<Estado>({ k: "cargando" });

  async function token() {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }

  useEffect(() => {
    let vivo = true;
    (async () => {
      const t = await token();
      if (!t) return setEstado({ k: "error", msg: "Inicia sesión para continuar." });
      const r = await fetch(`/api/oauth/solicitud?${new URLSearchParams(params).toString()}`, { headers: { Authorization: `Bearer ${t}` } });
      const j = await r.json().catch(() => ({}));
      if (!vivo) return;
      if (r.ok && j.estado === "redirigir" && typeof j.redirect_url === "string") {
        window.location.href = j.redirect_url;
        return;
      }
      if (r.ok && j.estado === "pedir") return setEstado({ k: "pedir", asistente: j.asistente, retorno: j.retorno, importa: j.importa === true, opcionImportar: j.opcion_importar === true });
      if (r.ok && j.estado === "no-permitido") return setEstado({ k: "no-permitido", asistente: j.asistente, motivo: j.motivo, volver: j.redirect_url });
      setEstado({ k: "error", msg: j.error ?? "La solicitud no es válida o ha caducado. Vuelve a conectar desde el asistente." });
    })().catch(() => vivo && setEstado({ k: "error", msg: "No se pudo cargar la solicitud." }));
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, supabase]);

  async function decidir(aprobar: boolean) {
    setEstado({ k: "enviando" });
    const t = await token();
    const r = await fetch("/api/oauth/autorizar", {
      method: "POST",
      headers: { Authorization: `Bearer ${t ?? ""}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...params, decision: aprobar ? "aprobar" : "denegar", ...(estado.k === "pedir" && estado.opcionImportar && incluirImportacion ? { incluir_importacion: true } : {}) }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok || typeof j.redirect_url !== "string") return setEstado({ k: "error", msg: j.error ?? "No se pudo completar. Vuelve a intentarlo desde el asistente." });
    window.location.href = j.redirect_url;
  }

  const boton = "py-3 rounded-xl text-[11px] font-semibold tracking-widest uppercase";
  const secundario = { background: "rgba(255,255,255,0.05)", border: "0.5px solid rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.85)", fontFamily: FONT };

  return (
    <div className="min-h-screen flex items-center justify-center px-5" style={{ background: "#080808" }}>
      <div className="w-full max-w-[400px] rounded-2xl px-5 py-6 space-y-4" style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.08)" }}>
        <p style={{ fontSize: 10, letterSpacing: "0.25em", textTransform: "uppercase", color: "rgba(42,191,191,0.7)", fontFamily: FONT }}>Conectar con IA</p>
        {estado.k === "cargando" || estado.k === "enviando" ? (
          <div className="flex justify-center py-6">
            <div className="w-5 h-5 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" />
          </div>
        ) : estado.k === "error" ? (
          <p className="text-sm" style={{ color: "rgba(255,255,255,0.75)", fontFamily: FONT, lineHeight: 1.5 }}>{estado.msg}</p>
        ) : estado.k === "no-permitido" ? (
          <>
            <p className="text-sm" style={{ color: "rgba(255,255,255,0.8)", fontFamily: FONT, lineHeight: 1.5 }}>{estado.motivo}</p>
            <button type="button" onClick={() => (window.location.href = estado.volver)} className={`w-full ${boton}`} style={secundario}>
              Volver a {estado.asistente}
            </button>
          </>
        ) : (
          <>
            <h1 style={{ fontFamily: "var(--font-serif)", fontSize: "1.5rem", color: "rgba(255,255,255,0.95)", lineHeight: 1.2 }}>{estado.asistente}</h1>
            <p className="text-sm" style={{ color: "rgba(255,255,255,0.75)", fontFamily: FONT, lineHeight: 1.5 }}>
              quiere <strong>leer</strong> tus entrenamientos de Lido Mare para responder a tus preguntas: sesiones, series, pesos, récords, volumen y progreso.
            </p>
            <ul className="text-xs space-y-1" style={{ color: "rgba(255,255,255,0.55)", fontFamily: FONT, lineHeight: 1.5 }}>
              <li>{estado.importa ? "· También podrá preparar imports de una sesión. Solo tú puedes guardarla tras revisar los datos aquí en Lido Mare. No podrá cambiar ni borrar sesiones." : "· Solo lectura: no podrá crear, cambiar ni borrar nada."}</li>
              <li>· Solo tus datos: no verá a otras personas, ni notas de tu entrenador, ni datos de salud.</li>
              <li>· Puedes desconectarlo cuando quieras en Perfil → Conectar con IA.</li>
            </ul>
            {estado.opcionImportar && <label className="flex items-start gap-2 text-sm text-white">
              <input type="checkbox" checked={incluirImportacion} onChange={(e)=>setIncluirImportacion(e.target.checked)} />
              <span>Permitir también que prepare entrenamientos para que yo los revise y guarde.</span>
            </label>}
            <p className="text-[11px]" style={{ color: "rgba(255,255,255,0.35)", fontFamily: FONT, wordBreak: "break-all" }}>Volverás a: {estado.retorno}</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => decidir(false)} className={`flex-1 ${boton}`} style={secundario}>
                Cancelar
              </button>
              <button type="button" onClick={() => decidir(true)} className={`flex-1 ${boton}`} style={{ background: "#2abfbf", color: "#000", fontFamily: FONT }}>
                Permitir
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function AutorizarPage() {
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ background: "#080808" }} />}>
      <Autorizar />
    </Suspense>
  );
}
