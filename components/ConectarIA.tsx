"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createBrowserClient } from "@supabase/ssr";

/**
 * Perfil → «Conectar con IA». Solo existe para las cuentas del piloto con
 * acceso habilitado (la API responde 404 al resto y aquí no se pinta nada).
 */
type Conexion = { id: string; asistente: string; desde: string; ultimo_uso: string | null };
type Datos = { url_mcp: string; acceso: { vigente: boolean; expira_en: string | null; revocado_en: string | null }; conexiones: Conexion[] };

const FONT = "var(--font-ui)";
const EYEBROW = { fontSize: 10, letterSpacing: "0.25em", textTransform: "uppercase" as const, color: "rgba(42,191,191,0.7)", fontFamily: FONT };
const TXT = { color: "rgba(255,255,255,0.75)", fontFamily: FONT, lineHeight: 1.5 };
const fecha = (iso: string) => new Date(iso).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });

const PASOS: Record<"claude" | "chatgpt", { titulo: string; pasos: string[]; nota: string }> = {
  claude: {
    titulo: "Claude",
    pasos: [
      "Abre claude.ai en el navegador y entra en Ajustes → Conectores (claude.ai/customize/connectors).",
      "Pulsa «Añadir» → «Añadir conector personalizado».",
      "Nombre: Lido Mare. URL: pega la dirección de arriba. Pulsa «Añadir».",
      "Pulsa «Conectar». Se abrirá Lido Mare: revisa el aviso y pulsa «Permitir».",
      "En un chat nuevo, activa Lido Mare en el menú de herramientas y pregunta, por ejemplo: «¿Cuál es mi récord en press banca?».",
    ],
    nota: "En el plan gratuito de Claude solo se puede tener un conector personalizado. Una vez conectado también funciona en la app del móvil.",
  },
  chatgpt: {
    titulo: "ChatGPT",
    pasos: [
      "Abre chatgpt.com en el navegador del ordenador (no desde la app del móvil).",
      "Ve a chatgpt.com/plugins y pulsa «+» → «Añadir servidor MCP personalizado». Si no aparece, activa antes el modo desarrollador en Ajustes → Aplicaciones → Ajustes avanzados.",
      "Nombre: Lido Mare. URL: pega la dirección de arriba. Autenticación: OAuth. Guarda.",
      "Se abrirá Lido Mare: revisa el aviso y pulsa «Permitir».",
      "En un chat nuevo, elige Lido Mare en el menú «+» y pregunta, por ejemplo: «¿Qué entrené en mi última sesión?».",
    ],
    nota: "Los nombres de los menús pueden cambiar. Si algo no coincide, busca «conector personalizado» o «servidor MCP» en los ajustes.",
  },
};

export default function ConectarIA() {
  const supabase = useMemo(() => createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!), []);
  const [datos, setDatos] = useState<Datos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [guia, setGuia] = useState<"claude" | "chatgpt" | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const llamar = useCallback(
    async (method: "GET" | "DELETE", id?: string) => {
      const { data: s } = await supabase.auth.getSession();
      if (!s.session) return null;
      const q = id ? `?id=${encodeURIComponent(id)}` : "";
      return fetch(`/api/oauth/conexiones${q}`, { method, headers: { Authorization: `Bearer ${s.session.access_token}` } });
    },
    [supabase]
  );

  const cargar = useCallback(async () => {
    const r = await llamar("GET");
    if (!r?.ok) return setDatos(null);
    setDatos((await r.json()) as Datos);
  }, [llamar]);

  useEffect(() => {
    let vivo = true;
    (async () => {
      const r = await llamar("GET");
      if (vivo && r?.ok) setDatos((await r.json()) as Datos);
    })();
    return () => {
      vivo = false;
    };
  }, [llamar]);

  async function desconectar(c: Conexion | null) {
    const msg = c ? `¿Desconectar ${c.asistente}? Dejará de poder leer tus entrenamientos al momento.` : "¿Desconectar todos los asistentes? Dejarán de poder leer tus entrenamientos al momento.";
    if (!confirm(msg)) return;
    setOcupado(true);
    const r = await llamar("DELETE", c?.id);
    setOcupado(false);
    if (!r?.ok) return setError("No se pudo desconectar. Inténtalo de nuevo.");
    setError(null);
    await cargar();
  }

  async function copiar() {
    if (!datos) return;
    try {
      await navigator.clipboard.writeText(datos.url_mcp);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    } catch {
      setError("No se pudo copiar. Mantén pulsada la dirección para copiarla.");
    }
  }

  if (!datos) return null;
  const { acceso, conexiones } = datos;

  return (
    <div className="rounded-2xl px-4 py-4 space-y-4" style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.08)" }}>
      <div className="space-y-1">
        <p style={EYEBROW}>Conectar con IA</p>
        <p className="text-sm" style={TXT}>
          Pregunta a ChatGPT o Claude por tus entrenamientos: récords, progreso, volumen o tu última sesión. Solo pueden <strong>leer</strong> tus datos, nunca cambiarlos.
        </p>
      </div>

      {!acceso.vigente ? (
        <p className="text-xs" style={{ ...TXT, color: "rgba(255,255,255,0.55)" }}>
          {acceso.revocado_en ? `Acceso desactivado el ${fecha(acceso.revocado_en)}.` : "El acceso ha caducado."} Habla con tu entrenador si quieres volver a activarlo.
        </p>
      ) : (
        <>
          <div className="space-y-2">
            <p className="text-xs" style={{ ...TXT, color: "rgba(255,255,255,0.55)" }}>Dirección para el asistente</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 truncate rounded-lg px-3 py-2 text-xs" style={{ background: "rgba(0,0,0,0.35)", color: "rgba(255,255,255,0.9)", userSelect: "all" }}>
                {datos.url_mcp}
              </code>
              <button type="button" onClick={copiar} className="shrink-0 px-3 py-2 rounded-xl text-[10px] font-semibold tracking-widest uppercase" style={{ background: "rgba(42,191,191,0.12)", border: "0.5px solid rgba(42,191,191,0.35)", color: "#2abfbf", fontFamily: FONT }}>
                {copiado ? "Copiada" : "Copiar"}
              </button>
            </div>
            {acceso.expira_en && <p style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", fontFamily: FONT }}>Disponible hasta el {fecha(acceso.expira_en)}.</p>}
          </div>

          <div className="space-y-2">
            <p className="text-xs" style={{ ...TXT, color: "rgba(255,255,255,0.55)" }}>¿Cómo se conecta?</p>
            <div className="flex gap-2">
              {(["claude", "chatgpt"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setGuia(guia === k ? null : k)}
                  className="flex-1 py-2.5 rounded-xl text-[11px] font-semibold tracking-widest uppercase"
                  style={guia === k ? { background: "#2abfbf", color: "#000", fontFamily: FONT } : { background: "rgba(255,255,255,0.05)", border: "0.5px solid rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.85)", fontFamily: FONT }}
                >
                  {PASOS[k].titulo}
                </button>
              ))}
            </div>
            {guia && (
              <div className="space-y-2 pt-1">
                <ol className="space-y-2">
                  {PASOS[guia].pasos.map((p, i) => (
                    <li key={i} className="flex gap-2 text-xs" style={TXT}>
                      <span className="shrink-0" style={{ color: "#2abfbf" }}>{i + 1}.</span>
                      <span>{p}</span>
                    </li>
                  ))}
                </ol>
                <p style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", fontFamily: FONT, lineHeight: 1.5 }}>{PASOS[guia].nota}</p>
              </div>
            )}
          </div>
        </>
      )}

      <div className="space-y-2">
        <p className="text-xs" style={{ ...TXT, color: "rgba(255,255,255,0.55)" }}>Asistentes conectados</p>
        {error && <p className="text-xs" style={{ color: "#ff8080", fontFamily: FONT }}>{error}</p>}
        {conexiones.length === 0 ? (
          <p className="text-xs" style={{ color: "rgba(255,255,255,0.45)", fontFamily: FONT }}>Ninguno. Nadie puede leer tus datos desde un asistente.</p>
        ) : (
          <ul className="space-y-2">
            {conexiones.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm truncate" style={{ color: "rgba(255,255,255,0.9)", fontFamily: FONT }}>{c.asistente}</p>
                  <p style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", fontFamily: FONT }}>
                    Solo lectura · desde {fecha(c.desde)}
                    {c.ultimo_uso ? ` · último uso ${fecha(c.ultimo_uso)}` : ""}
                  </p>
                </div>
                <button type="button" disabled={ocupado} onClick={() => desconectar(c)} className="shrink-0 px-3 py-2 rounded-xl text-[10px] font-semibold tracking-widest uppercase disabled:opacity-40" style={{ background: "rgba(255,128,128,0.06)", border: "0.5px solid rgba(255,128,128,0.3)", color: "rgba(255,128,128,0.85)", fontFamily: FONT }}>
                  Desconectar
                </button>
              </li>
            ))}
          </ul>
        )}
        {conexiones.length > 1 && (
          <button type="button" disabled={ocupado} onClick={() => desconectar(null)} className="w-full py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase disabled:opacity-40" style={{ background: "rgba(255,128,128,0.06)", border: "0.5px solid rgba(255,128,128,0.3)", color: "rgba(255,128,128,0.85)", fontFamily: FONT }}>
            Desconectar todos
          </button>
        )}
      </div>
    </div>
  );
}
