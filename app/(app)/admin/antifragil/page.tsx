"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";

import { isAdmin } from "@/lib/admin";
import { CONFIRMAR_DESCARTE, crearEntrenoDirecto, descartarEntreno, urlLive } from "@/lib/antifragil/inicioRapido";

type UsuarioRow = {
  id: string;
  email: string;
  full_name: string | null;
  sesion_activa: { sesion_id: string; entreno_id: string; desde: string } | null;
  ultima_sesion: string | null;
};

type SesionReciente = {
  id: string;
  user_id: string;
  fecha: string;
  rpe: number | null;
  duracion_minutos: number | null;
  tipo_resumen: string | null;
  entreno_nombre: string | null;
  cliente_email: string;
  cliente_nombre: string | null;
};

const TIPO_META: Record<string, { label: string; color: string; bg: string; border: string }> = {
  fuerza: { label: "Fuerza", color: "#ff8060", bg: "rgba(255,128,96,0.1)", border: "rgba(255,128,96,0.35)" },
  cardio: { label: "Cardio", color: "#ffb040", bg: "rgba(255,176,64,0.1)", border: "rgba(255,176,64,0.35)" },
  funcional: { label: "Funcional", color: "#2abfbf", bg: "rgba(42,191,191,0.12)", border: "rgba(42,191,191,0.4)" },
  mixto: { label: "Mixto", color: "rgba(255,255,255,0.7)", bg: "rgba(255,255,255,0.06)", border: "rgba(255,255,255,0.18)" },
};

function tipoMeta(t: string | null) {
  if (!t) return null;
  return TIPO_META[t] ?? null;
}

function formatFecha(s: string): string {
  const d = new Date(s + "T12:00:00");
  return d.toLocaleDateString("es-ES", { day: "numeric", month: "short" });
}

function getSupabase() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
}

const GLASS: React.CSSProperties = {
  background: "rgba(255,255,255,0.04)",
  backdropFilter: "blur(20px) saturate(180%)",
  WebkitBackdropFilter: "blur(20px) saturate(180%)",
  border: "0.5px solid rgba(255,255,255,0.08)",
  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.06), 0 4px 24px rgba(0,0,0,0.4)",
};

function displayName(u: UsuarioRow): string {
  return u.full_name?.trim() || u.email.split("@")[0];
}

export default function AntifragilListPage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [users, setUsers] = useState<UsuarioRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sesiones, setSesiones] = useState<SesionReciente[]>([]);
  // Acción en curso por cliente ("entrenar" | "descartar") y su error.
  const [accion, setAccion] = useState<{ userId: string; tipo: "entrenar" | "descartar" } | null>(null);
  const [accionError, setAccionError] = useState<{ userId: string; msg: string } | null>(null);

  // «Entrenar»: un toque → sesión en vivo ya empezada.
  async function entrenar(u: UsuarioRow) {
    if (!token || accion) return;
    setAccion({ userId: u.id, tipo: "entrenar" });
    setAccionError(null);
    try {
      const id = await crearEntrenoDirecto(u.id, token);
      router.push(urlLive(u.id, id, { directo: true }));
    } catch (e) {
      setAccionError({ userId: u.id, msg: e instanceof Error ? e.message : "Error de red" });
      setAccion(null);
    }
  }

  // «Descartar»: elimina la sesión sin terminar; no empieza otra.
  async function descartar(u: UsuarioRow) {
    if (!token || accion || !u.sesion_activa) return;
    if (!confirm(CONFIRMAR_DESCARTE)) return;
    setAccion({ userId: u.id, tipo: "descartar" });
    setAccionError(null);
    try {
      await descartarEntreno(u.id, { sesionId: u.sesion_activa.sesion_id, entrenoId: u.sesion_activa.entreno_id }, token);
      setUsers((prev) => prev.map((x) => (x.id === u.id ? { ...x, sesion_activa: null } : x)));
    } catch (e) {
      setAccionError({ userId: u.id, msg: e instanceof Error ? e.message : "Error de red" });
    } finally {
      setAccion(null);
    }
  }
  useEffect(() => {
    getSupabase()
      .auth.getSession()
      .then(({ data }) => {
        if (!data.session || !isAdmin(data.session.user.email)) {
          router.replace("/");
        } else {
          setToken(data.session.access_token);
          setChecking(false);
        }
      });
  }, [router]);

  useEffect(() => {
    if (checking || !token) return;
    Promise.all([
      fetch("/api/admin/antifragil/clientes", { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json()),
      fetch("/api/admin/antifragil/sesiones-recientes", { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json()),
    ])
      .then(([clientesData, sesionData]) => {
        if (clientesData.error) setError(clientesData.error);
        else setUsers(clientesData.clientes as UsuarioRow[]);
        if (!sesionData.error && Array.isArray(sesionData.sesiones)) {
          setSesiones(sesionData.sesiones as SesionReciente[]);
        }
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
  }, [checking, token]);

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: "#080808" }}>
        <div className="w-5 h-5 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const EYEBROW: React.CSSProperties = {
    fontSize: 10,
    letterSpacing: "0.25em",
    textTransform: "uppercase",
    color: "rgba(42,191,191,0.7)",
    fontFamily: "var(--font-ui)",
  };

  return (
    <div className="min-h-screen" style={{ background: "#080808" }}>
      <div className="px-5 pt-14 pb-6">
        <p style={EYEBROW}>Antifrágil · Entrenador</p>
        <h1
          className="mt-0.5"
          style={{ fontFamily: "var(--font-serif)", fontSize: "1.75rem", fontWeight: 400, lineHeight: 1.1, color: "rgba(255,255,255,0.95)" }}
        >
          Entrenos
        </h1>
      </div>

      <div className="px-4 pb-16 space-y-6">
        {error && (
          <p className="text-xs text-center" style={{ color: "#ff8080", fontFamily: "var(--font-ui)" }}>{error}</p>
        )}

        {/* Clientes Antifrágil */}
        <section>
          <p className="mb-3 px-1" style={EYEBROW}>Clientes Antifrágil</p>
          {loading ? (
            <div className="flex justify-center py-8">
              <div className="w-5 h-5 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" />
            </div>
          ) : users.length === 0 ? (
            <div className="rounded-2xl px-6 py-10 text-center" style={GLASS}>
              <p style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em", lineHeight: 1.6 }}>
                Aún no hay clientes Antifrágil.
              </p>
              <p style={{ fontSize: 12, color: "rgba(255,255,255,0.25)", fontFamily: "var(--font-ui)", marginTop: 8 }}>
                Da de alta clientes desde la pestaña Clientes.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {users.map((u) => (
                <div key={u.id} className="rounded-2xl px-5 py-4" style={GLASS}>
                  <div className="flex items-center gap-2 mb-1">
                    <p className="truncate min-w-0 flex-1" style={{ fontFamily: "var(--font-serif)", fontSize: 18, fontWeight: 400, color: "rgba(255,255,255,0.95)" }}>
                      {displayName(u)}
                    </p>
                    <span
                      className="shrink-0 text-[9px] tracking-[0.2em] uppercase font-semibold px-2 py-0.5 rounded"
                      style={{
                        background: "rgba(42,191,191,0.12)",
                        border: "0.5px solid rgba(42,191,191,0.4)",
                        color: "#2abfbf",
                        fontFamily: "var(--font-ui)",
                      }}
                    >
                      Antifrágil
                    </span>
                  </div>
                  <p className="truncate mb-3" style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em" }}>
                    {u.sesion_activa ? (
                      <span style={{ color: "#2abfbf" }}>● Sesión activa desde {formatFecha(u.sesion_activa.desde.slice(0, 10))}</span>
                    ) : u.ultima_sesion ? (
                      <>Último entreno: {formatFecha(u.ultima_sesion)}</>
                    ) : (
                      <>Sin entrenos registrados</>
                    )}
                  </p>
                  <div className="flex gap-2">
                    {u.sesion_activa ? (
                      <Link
                        href={urlLive(u.id, u.sesion_activa.entreno_id)}
                        className="flex-1 flex items-center justify-center text-center py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase transition-all active:scale-[0.98]"
                        style={{
                          background: "#2abfbf",
                          color: "#000",
                          fontFamily: "var(--font-ui)",
                          boxShadow: "0 4px 16px rgba(42,191,191,0.3), inset 0 1px 0 rgba(255,255,255,0.25)",
                          textDecoration: "none",
                        }}
                      >
                        Reanudar
                      </Link>
                    ) : (
                      <button
                        type="button"
                        onClick={() => entrenar(u)}
                        disabled={!!accion}
                        className="flex-1 flex items-center justify-center text-center py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase transition-all active:scale-[0.98] disabled:opacity-70"
                        style={{
                          background: "#2abfbf",
                          color: "#000",
                          fontFamily: "var(--font-ui)",
                          boxShadow: "0 4px 16px rgba(42,191,191,0.3), inset 0 1px 0 rgba(255,255,255,0.25)",
                          border: "none",
                        }}
                      >
                        {accion?.userId === u.id && accion.tipo === "entrenar" ? "Iniciando…" : "Entrenar"}
                      </button>
                    )}
                    {u.sesion_activa && (
                      <button
                        type="button"
                        onClick={() => descartar(u)}
                        disabled={!!accion}
                        className="flex-1 flex items-center justify-center text-center py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase transition-all active:scale-[0.98] disabled:opacity-60"
                        style={{
                          background: "rgba(255,128,128,0.06)",
                          border: "0.5px solid rgba(255,128,128,0.25)",
                          color: "rgba(255,128,128,0.8)",
                          fontFamily: "var(--font-ui)",
                        }}
                      >
                        {accion?.userId === u.id && accion.tipo === "descartar" ? "Descartando…" : "Descartar"}
                      </button>
                    )}
                    <Link
                      href={`/admin/antifragil/${u.id}`}
                      className="flex-1 flex items-center justify-center text-center py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase transition-colors active:scale-[0.98]"
                      style={{
                        background: "rgba(42,191,191,0.08)",
                        border: "0.5px solid rgba(42,191,191,0.3)",
                        color: "#2abfbf",
                        fontFamily: "var(--font-ui)",
                        textDecoration: "none",
                      }}
                    >
                      Ficha
                    </Link>
                  </div>
                  {accionError?.userId === u.id && (
                    <p className="mt-2 text-xs" style={{ color: "#ff8080", fontFamily: "var(--font-ui)" }}>{accionError.msg}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Sesiones recientes */}
        <section>
          <p className="mb-3 px-1" style={EYEBROW}>Sesiones recientes</p>
          {sesiones.length === 0 ? (
            <div className="rounded-2xl px-6 py-8 text-center" style={GLASS}>
              <p style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em", lineHeight: 1.6 }}>
                Sin sesiones recientes
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {sesiones.map((s) => {
                const meta = tipoMeta(s.tipo_resumen);
                const nombre = s.cliente_nombre?.trim() || s.cliente_email.split("@")[0];
                return (
                  <Link
                    key={s.id}
                    href={`/admin/antifragil/${s.user_id}/sesion/${s.id}?volver=panel`}
                    className="block rounded-2xl px-4 py-3.5"
                    style={{ ...GLASS, textDecoration: "none" }}
                  >
                    <div className="flex items-center justify-between gap-3 mb-1">
                      <div className="flex items-center gap-2 min-w-0">
                        {meta && (
                          <span
                            className="shrink-0 text-[9px] tracking-[0.2em] uppercase font-semibold px-2 py-0.5 rounded"
                            style={{
                              background: meta.bg,
                              border: `0.5px solid ${meta.border}`,
                              color: meta.color,
                              fontFamily: "var(--font-ui)",
                            }}
                          >
                            {meta.label}
                          </span>
                        )}
                        <p className="truncate" style={{ fontSize: 16, fontWeight: 400, color: "rgba(255,255,255,0.95)", fontFamily: "var(--font-serif)", letterSpacing: "0.01em" }}>
                          {nombre}
                        </p>
                      </div>
                      <span style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em" }}>
                        {formatFecha(s.fecha)}
                      </span>
                    </div>
                    <div className="flex items-center gap-3" style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em" }}>
                      {s.entreno_nombre && <span className="truncate">{s.entreno_nombre}</span>}
                      {s.duracion_minutos != null && <span>{s.duracion_minutos} min</span>}
                      {s.rpe != null && <span>RPE {s.rpe}/10</span>}
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
