"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";
import IniciarSesion from "@/components/antifragil/IniciarSesion";
import TrainingStats from "@/components/antifragil/TrainingStats";
import TrainerNotes from "@/components/antifragil/TrainerNotes";
import AccesoMcp from "@/components/antifragil/AccesoMcp";

import { isAdmin } from "@/lib/admin";
import { clearLiveDraft, loadLiveActive, loadLiveDraft, type LiveActive } from "@/lib/liveDraft";

type ClienteData = {
  user: {
    id: string;
    email: string;
    full_name: string | null;
    is_antifragil: boolean;
    peso_kg: number | null;
    altura_cm: number | null;
    fecha_nacimiento: string | null;
    sexo: string | null;
  };
  entrenos: Array<{
    id: string;
    tipo: "fuerza" | "cardio" | "funcional" | string;
    nombre: string | null;
    estado: string;
    created_at: string;
  }>;
  sesiones: Array<{
    id: string;
    fecha: string;
    completada: boolean;
    duracion_minutos: number | null;
    rpe: number | null;
    comentario: string | null;
    entreno_id: string;
    entrenos_antifragil: { tipo: string; nombre: string | null } | null;
  }>;
  /** Sesión iniciada y sin guardar (puede estar en otro dispositivo). */
  sesion_activa?: { sesion_id: string; entreno_id: string; desde: string } | null;
};

type SesionCliente = {
  id: string;
  fecha: string;
  origen: "usuario" | "admin";
  dia_nombre: string | null;
  rutina_nombre: string | null;
  entreno_id: string | null;
  entreno_nombre: string | null;
  tipo_resumen: string | null;
  duracion_minutos: number | null;
  rpe: number | null;
};

function formatFechaCorta(dateStr: string) {
  const [y, m, d] = dateStr.split("-");
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  return date.toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" });
}

const TIPO_META: Record<string, { label: string; color: string; bg: string; border: string }> = {
  fuerza: { label: "Fuerza", color: "#ff8060", bg: "rgba(255,128,96,0.1)", border: "rgba(255,128,96,0.35)" },
  cardio: { label: "Cardio", color: "#ffb040", bg: "rgba(255,176,64,0.1)", border: "rgba(255,176,64,0.35)" },
  funcional: { label: "Funcional", color: "#2abfbf", bg: "rgba(42,191,191,0.12)", border: "rgba(42,191,191,0.4)" },
};

function tipoMeta(tipo: string) {
  return TIPO_META[tipo] ?? { label: tipo, color: "rgba(255,255,255,0.55)", bg: "rgba(255,255,255,0.05)", border: "rgba(255,255,255,0.15)" };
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

const EYEBROW: React.CSSProperties = {
  fontSize: 10,
  letterSpacing: "0.25em",
  textTransform: "uppercase",
  color: "rgba(42,191,191,0.7)",
  fontFamily: "var(--font-ui)",
};

function TipoIcon({ tipo, color }: { tipo: string; color: string }) {
  if (tipo === "fuerza") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
        <path d="M6 9h2v6H6zM16 9h2v6h-2zM4 11h2v2H4zM18 11h2v2h-2zM8 11h8v2H8z" fill={color}/>
      </svg>
    );
  }
  if (tipo === "cardio") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
        <path d="M12 21s-7-4.5-7-10a4 4 0 017-2.6A4 4 0 0119 11c0 5.5-7 10-7 10z" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    );
  }
  if (tipo === "funcional") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="6" r="2" stroke={color} strokeWidth="1.5"/>
        <path d="M12 8v6M9 14l3-2 3 2M9 20l3-6 3 6" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="6" stroke={color} strokeWidth="1.5"/>
    </svg>
  );
}

function DatoPersonal({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[9px] tracking-[0.18em] uppercase mb-0.5" style={{ color: "rgba(255,255,255,0.35)", fontFamily: "var(--font-ui)" }}>
        {label}
      </p>
      <p className="text-sm" style={{ color: "rgba(255,255,255,0.9)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em" }}>
        {value}
      </p>
    </div>
  );
}

function capital(s: string): string {
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatNacimiento(s: string): string {
  const d = new Date(s + "T12:00:00");
  return d.toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="16" height="16" viewBox="0 0 24 24" fill="none"
      style={{ transition: "transform 0.3s ease", transform: open ? "rotate(180deg)" : "rotate(0deg)" }}
    >
      <path d="M6 9l6 6 6-6" stroke="rgba(255,255,255,0.4)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

type Tab = "entrenos" | "progreso" | "historial" | "datos";
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: "entrenos", label: "Entrenos" },
  { id: "progreso", label: "Progreso" },
  { id: "historial", label: "Historial" },
  { id: "datos", label: "Datos" },
];
const esTab = (v: string | null): v is Tab => TABS.some((t) => t.id === v);
const HISTORIAL_PASO = 10;

/** Tarjeta de métrica (mismo estilo que las estadísticas del cliente). */
function Metrica({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl px-3 py-3 min-w-0" style={GLASS}>
      <p className="truncate" style={{ fontSize: 9, letterSpacing: "0.18em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)", fontFamily: "var(--font-ui)" }}>{label}</p>
      <p className="mt-1 truncate" style={{ fontSize: 18, color: "rgba(255,255,255,0.95)", fontFamily: "var(--font-ui)", fontVariantNumeric: "tabular-nums" }}>{value}</p>
      {sub && <p className="mt-0.5 truncate" style={{ fontSize: 10, color: "rgba(255,255,255,0.45)", fontFamily: "var(--font-ui)" }}>{sub}</p>}
    </div>
  );
}

/** Apartado secundario desplegable. */
function Desplegable({ titulo, contador, abierto, onToggle, children }: { titulo: string; contador?: string | number; abierto: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <section>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={abierto}
        className="w-full rounded-2xl px-4 py-3.5 flex items-center gap-3 transition-all active:scale-[0.99]"
        style={GLASS}
      >
        <div className="flex-1 text-left">
          <p style={EYEBROW}>{titulo}</p>
        </div>
        {contador != null && (
          <span className="text-[10px] font-mono tabular-nums mr-1" style={{ color: "rgba(255,255,255,0.3)", fontFamily: "var(--font-ui)" }}>
            {contador}
          </span>
        )}
        <Chevron open={abierto} />
      </button>
      {abierto && <div className="mt-3">{children}</div>}
    </section>
  );
}

function diasDesde(fecha: string): string {
  const d = new Date(fecha + "T12:00:00");
  const hoy = new Date();
  hoy.setHours(12, 0, 0, 0);
  const n = Math.round((hoy.getTime() - d.getTime()) / 86_400_000);
  if (Number.isNaN(n)) return "";
  if (n <= 0) return "Hoy";
  if (n === 1) return "Ayer";
  return `${n} días`;
}

function formatFecha(fecha: string): string {
  const d = new Date(fecha + "T12:00:00");
  return d.toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
}

export default function ClienteDetailPage() {
  const router = useRouter();
  const pathname = usePathname();
  const rawParams = useParams();
  const searchParams = useSearchParams();
  const autoIniciar = searchParams.get("iniciar") === "1";
  const getToken = useCallback(async () => {
    const { data } = await getSupabase().auth.getSession();
    return data.session?.access_token ?? null;
  }, []);
  const userId =
    typeof rawParams?.userId === "string"
      ? rawParams.userId
      : Array.isArray(rawParams?.userId)
      ? rawParams.userId[0]
      : "";

  const [checking, setChecking] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [data, setData] = useState<ClienteData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [duplicandoId, setDuplicandoId] = useState<string | null>(null);
  const [borrandoId, setBorrandoId] = useState<string | null>(null);
  const [iniciandoVacio, setIniciandoVacio] = useState(false);
  // El apartado vive en la URL (?tab=): al volver de una sesión se queda donde estaba.
  const tabUrl = searchParams.get("tab");
  const [tab, setTabState] = useState<Tab>(esTab(tabUrl) ? tabUrl : "entrenos");
  useEffect(() => {
    if (esTab(tabUrl)) setTabState(tabUrl);
  }, [tabUrl]);
  function setTab(t: Tab) {
    setTabState(t);
    const qs = new URLSearchParams(searchParams.toString());
    qs.set("tab", t);
    qs.delete("iniciar");
    router.replace(`${pathname}?${qs}`, { scroll: false });
  }
  const [siguientesOpen, setSiguientesOpen] = useState(false);
  const [rutinaOpen, setRutinaOpen] = useState(false);
  const [historialVisibles, setHistorialVisibles] = useState(HISTORIAL_PASO);
  const [sesiones28, setSesiones28] = useState(0);
  const [historialCliente, setHistorialCliente] = useState<SesionCliente[]>([]);
  const [historialClienteLoading, setHistorialClienteLoading] = useState(true);
  const [rutinaActiva, setRutinaActiva] = useState<{ id: string; nombre: string } | null>(null);
  const [rutinaLoading, setRutinaLoading] = useState(true);

  // Entreno en vivo a medias de este cliente (la app se cerró sin guardar).
  const [liveActive, setLiveActive] = useState<LiveActive | null>(null);
  useEffect(() => {
    const a = loadLiveActive();
    const draft = a && a.userId === userId ? loadLiveDraft(a.entrenoId, userId) : null;
    setLiveActive(a && draft && data?.sesion_activa?.sesion_id === draft.sesionId && data.sesion_activa.entreno_id === a.entrenoId ? a : null);
  }, [userId, data]);

  function descartarYEmpezar() {
    if (!liveActive) return;
    if (!confirm("¿Descartar el entreno en curso? Se perderá lo que marcaste sin guardar.")) return;
    clearLiveDraft(liveActive.entrenoId);
    setLiveActive(null);
    iniciarEntrenoVacio();
  }

  async function iniciarEntrenoVacio() {
    if (!token || !userId) return;
    setIniciandoVacio(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/antifragil/${userId}/entrenos`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ nombre: null, estado: "programado", bloques: [] }),
      });
      const j = await res.json();
      if (!res.ok) {
        setError(j.error ?? `No se pudo iniciar el entreno (HTTP ${res.status})`);
        setIniciandoVacio(false);
        return;
      }
      router.push(`/admin/antifragil/${userId}/entreno/${j.id}/live`);
    } catch (err: any) {
      setError(err?.message ?? "Error de red al iniciar el entreno");
      setIniciandoVacio(false);
    }
  }

  async function borrarEntreno(entrenoId: string) {
    if (!token || !userId) return;
    if (!confirm("¿Borrar este entreno? Esta acción no se puede deshacer.")) return;
    setBorrandoId(entrenoId);
    setError(null);
    const res = await fetch(`/api/admin/antifragil/${userId}/entrenos/${entrenoId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    setBorrandoId(null);
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      setError(j.error ?? "No se pudo borrar el entreno");
      return;
    }
    const refreshed = await fetch(`/api/admin/antifragil/${userId}`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    if (refreshed.error) setError(refreshed.error);
    else setData(refreshed as ClienteData);
  }

  async function duplicar(entrenoId: string) {
    if (!token || !userId) return;
    setDuplicandoId(entrenoId);
    const res = await fetch(`/api/admin/antifragil/${userId}/entrenos/${entrenoId}/duplicar`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    setDuplicandoId(null);
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      setError(j.error ?? "No se pudo duplicar");
      return;
    }
    const refreshed = await fetch(`/api/admin/antifragil/${userId}`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    if (refreshed.error) setError(refreshed.error);
    else setData(refreshed as ClienteData);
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
    if (checking || !token || !userId) return;
    fetch(`/api/admin/antifragil/${userId}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((res) => {
        if (res.error) setError(res.error);
        else setData(res as ClienteData);
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
  }, [checking, token, userId]);

  useEffect(() => {
    if (checking || !userId) return;
    setRutinaLoading(true);
    const supabase = getSupabase();
    supabase
      .from("rutinas")
      .select("id, nombre")
      .eq("user_id", userId)
      .eq("activa", true)
      .maybeSingle()
      .then(({ data }) => {
        setRutinaActiva(data ? { id: data.id, nombre: data.nombre } : null);
        setRutinaLoading(false);
      });
  }, [checking, userId]);

  useEffect(() => {
    if (checking || !userId) return;
    setHistorialClienteLoading(true);
    const supabase = getSupabase();
    supabase
      .from("sesiones")
      .select(
        "id, fecha, dia_id, origen, tipo_resumen, duracion_minutos, rpe, entreno_id, " +
        "rutina_dias(nombre, rutinas(nombre)), entrenos_antifragil:entreno_id(nombre)"
      )
      .eq("user_id", userId)
      .eq("completada", true)
      .order("fecha", { ascending: false })
      .limit(50)
      .then(({ data }) => {
        const rows = (data ?? []) as any[];
        const hace28 = new Date(Date.now() - 28 * 86_400_000).toISOString().slice(0, 10);
        setSesiones28(rows.filter((s) => typeof s.fecha === "string" && s.fecha >= hace28).length);
        setHistorialCliente(
          rows.map((s) => {
            const rd = Array.isArray(s.rutina_dias) ? s.rutina_dias[0] : s.rutina_dias;
            const ent = Array.isArray(s.entrenos_antifragil) ? s.entrenos_antifragil[0] : s.entrenos_antifragil;
            return {
              id: s.id,
              fecha: s.fecha,
              origen: (s.origen ?? "usuario") as "usuario" | "admin",
              dia_nombre: rd?.nombre ?? null,
              rutina_nombre: rd?.rutinas?.nombre ?? null,
              entreno_id: s.entreno_id ?? null,
              entreno_nombre: ent?.nombre ?? null,
              tipo_resumen: s.tipo_resumen ?? null,
              duracion_minutos: s.duracion_minutos ?? null,
              rpe: s.rpe ?? null,
            };
          })
        );
        setHistorialClienteLoading(false);
      });
  }, [checking, userId]);

  if (checking || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: "#080808" }}>
        <div className="w-5 h-5 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen" style={{ background: "#080808" }}>
        <div className="px-5 pt-14 pb-6 flex items-center gap-3">
          <Link href="/admin/antifragil" className="shrink-0" style={{ color: "rgba(255,255,255,0.4)" }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <path d="M15 18l-6-6 6-6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </Link>
          <h1 className="text-lg font-light" style={{ color: "rgba(255,255,255,0.9)", fontFamily: "var(--font-ui)" }}>Cliente</h1>
        </div>
        <p className="text-xs text-center py-8" style={{ color: "#ff8080", fontFamily: "var(--font-ui)" }}>{error ?? "No se pudo cargar"}</p>
      </div>
    );
  }

  const nombre = data.user.full_name?.trim() || data.user.email.split("@")[0];
  const ultimaGuardada = data.sesiones[0] ?? null;

  return (
    <div className="min-h-screen" style={{ background: "#080808" }}>
      {/* Header */}
      <div className="px-5 pt-14 pb-6 flex items-center gap-3">
        <Link href="/admin/antifragil" className="shrink-0" style={{ color: "rgba(255,255,255,0.4)" }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path d="M15 18l-6-6 6-6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </Link>
        <div className="min-w-0">
          <p style={EYEBROW}>Cliente</p>
          <div className="flex items-center gap-2 mt-0.5">
            <h1
              className="truncate"
              style={{ fontFamily: "var(--font-serif)", fontSize: "1.9rem", fontWeight: 500, lineHeight: 1.1, letterSpacing: "-0.005em", color: "rgba(255,255,255,0.95)" }}
            >
              {nombre}
            </h1>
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
          <p className="truncate mt-1" style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", fontFamily: "var(--font-ui)" }}>
            {data.user.email}
          </p>
        </div>
      </div>

      <div className="px-4 pb-16 space-y-6">
        <div
          className="sticky z-20 -mx-4 px-4 py-2"
          style={{ top: 0, background: "rgba(8,8,8,0.82)", backdropFilter: "blur(16px)", WebkitBackdropFilter: "blur(16px)" }}
        >
          <div className="flex gap-1 p-1 rounded-2xl" role="tablist" aria-label="Apartados del cliente" style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.08)" }}>
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className="flex-1 rounded-xl py-2.5 text-[11px] font-semibold tracking-wider uppercase transition-colors"
                style={{
                  background: tab === t.id ? "rgba(42,191,191,0.14)" : "transparent",
                  color: tab === t.id ? "#2abfbf" : "rgba(255,255,255,0.55)",
                  border: tab === t.id ? "0.5px solid rgba(42,191,191,0.4)" : "0.5px solid transparent",
                  fontFamily: "var(--font-ui)",
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        {tab === "entrenos" && <>
        {/* Métricas rápidas */}
        <div className="grid grid-cols-3 gap-2">
          <Metrica label="Último" value={ultimaGuardada ? diasDesde(ultimaGuardada.fecha) : "—"} sub={ultimaGuardada ? formatFechaCorta(ultimaGuardada.fecha) : "sin entrenos"} />
          <Metrica label="28 días" value={historialClienteLoading ? "…" : String(sesiones28)} sub={sesiones28 === 1 ? "sesión" : "sesiones"} />
          <Metrica label="Programados" value={String(data.entrenos.length)} sub={data.entrenos.length === 1 ? "entreno" : "entrenos"} />
        </div>
        {/* CTA: Entrenar ahora — crea entreno vacío y entra DIRECTAMENTE en modo en vivo */}
        <div className="space-y-2">
          {liveActive ? (
            <>
              <button
                type="button"
                onClick={() => router.push(`/admin/antifragil/${liveActive.userId}/entreno/${liveActive.entrenoId}/live`)}
                className="w-full py-4 rounded-2xl text-sm font-semibold tracking-widest uppercase transition-all active:scale-[0.98] text-center"
                style={{
                  background: "#2abfbf",
                  color: "#000",
                  fontFamily: "var(--font-ui)",
                  boxShadow: "0 4px 24px rgba(42,191,191,0.4), inset 0 1px 0 rgba(255,255,255,0.25)",
                  border: "none",
                }}
              >
                Reanudar entreno en curso
              </button>
              <button
                type="button"
                onClick={descartarYEmpezar}
                disabled={iniciandoVacio}
                className="block w-full py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase transition-all text-center disabled:opacity-60"
                style={{
                  background: "rgba(255,128,128,0.06)",
                  border: "0.5px solid rgba(255,128,128,0.25)",
                  color: "rgba(255,128,128,0.8)",
                  fontFamily: "var(--font-ui)",
                }}
              >
                {iniciandoVacio ? "Iniciando…" : "Descartar y empezar uno nuevo"}
              </button>
            </>
          ) : (
            <>
              {data.sesion_activa && (
                <div className="rounded-2xl px-4 py-3 space-y-2" style={{ background: "rgba(255,200,80,0.06)", border: "0.5px solid rgba(255,200,80,0.25)" }}>
                  <p className="text-xs" style={{ color: "rgba(255,220,150,0.95)", fontFamily: "var(--font-ui)", lineHeight: 1.5 }}>
                    Hay una sesión iniciada el {new Date(data.sesion_activa.desde).toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} sin guardar. Lo marcado solo está en el dispositivo donde se empezó.
                  </p>
                  <button
                    type="button"
                    onClick={() => router.push(`/admin/antifragil/${data.user.id}/entreno/${data.sesion_activa!.entreno_id}/live`)}
                    className="w-full py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase"
                    style={{ background: "rgba(255,200,80,0.1)", border: "0.5px solid rgba(255,200,80,0.35)", color: "#ffc850", fontFamily: "var(--font-ui)" }}
                  >
                    Continuar esa sesión aquí
                  </button>
                </div>
              )}
              <IniciarSesion
                userId={data.user.id}
                clienteNombre={nombre}
                getToken={getToken}
                autoOpen={autoIniciar}
                ultimaSesion={(() => {
                  const u = [...data.sesiones].filter((x) => x.completada && x.entreno_id).sort((x, y) => y.fecha.localeCompare(x.fecha))[0];
                  return u ? { id: u.id, fecha: u.fecha, nombre: u.entrenos_antifragil?.nombre ?? null } : null;
                })()}
                programados={data.entrenos.map((e) => ({ id: e.id, nombre: e.nombre, tipo: e.tipo }))}
              />
            </>
          )}
          <Link
            href={`/admin/antifragil/${data.user.id}/entreno/nuevo`}
            className="block w-full py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase transition-all text-center"
            style={{
              background: "rgba(255,255,255,0.04)",
              border: "0.5px solid rgba(255,255,255,0.12)",
              color: "rgba(255,255,255,0.6)",
              fontFamily: "var(--font-ui)",
              textDecoration: "none",
            }}
          >
            Programar nuevo entreno
          </Link>
        </div>


          {ultimaGuardada && (
            <Link href={`/admin/antifragil/${data.user.id}/sesion/${ultimaGuardada.id}`} className="block rounded-2xl px-4 py-3.5" style={{ ...GLASS, textDecoration: "none" }}>
              <div className="flex items-center justify-between gap-3">
                <p style={EYEBROW}>Último entreno guardado</p>
                <span style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", fontFamily: "var(--font-ui)" }}>{formatFecha(ultimaGuardada.fecha)}</span>
              </div>
              <p className="mt-1.5 truncate" style={{ fontSize: 15, color: "rgba(255,255,255,0.92)", fontFamily: "var(--font-serif)" }}>
                {ultimaGuardada.entrenos_antifragil?.nombre || "Sesión Antifrágil"}
              </p>
              <div className="mt-1 flex items-center gap-3" style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", fontFamily: "var(--font-ui)" }}>
                {ultimaGuardada.duracion_minutos != null && <span>{ultimaGuardada.duracion_minutos} min</span>}
                {ultimaGuardada.rpe != null && <span>RPE {ultimaGuardada.rpe}/10</span>}
                <span className="ml-auto" style={{ color: "#2abfbf" }}>Ver sesión →</span>
              </div>
            </Link>
          )}
        {/* Siguientes entrenos (secundario) */}
        <Desplegable titulo="Siguientes entrenos" contador={data.entrenos.length} abierto={siguientesOpen} onToggle={() => setSiguientesOpen((v) => !v)}>
          {data.entrenos.length === 0 ? (
            <div className="rounded-2xl px-5 py-8 text-center" style={GLASS}>
              <p style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", fontFamily: "var(--font-ui)", lineHeight: 1.5 }}>
                Sin entrenos programados
              </p>
              <p style={{ fontSize: 11, color: "rgba(255,255,255,0.25)", fontFamily: "var(--font-ui)", marginTop: 6, letterSpacing: "0.02em" }}>
                Programa el próximo entreno desde «Entrenar ahora»
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {data.entrenos.map((e) => {
                const meta = tipoMeta(e.tipo);
                return (
                  <div key={e.id} className="rounded-2xl px-4 py-4 flex items-center justify-between gap-3" style={GLASS}>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <span
                          className="shrink-0 inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[9px] tracking-[0.2em] uppercase font-semibold"
                          style={{
                            background: meta.bg,
                            border: `0.5px solid ${meta.border}`,
                            color: meta.color,
                            fontFamily: "var(--font-ui)",
                          }}
                        >
                          <TipoIcon tipo={e.tipo} color={meta.color} />
                          {meta.label}
                        </span>
                      </div>
                      <p
                        className="truncate"
                        style={{ fontSize: 14, color: "rgba(255,255,255,0.85)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em" }}
                      >
                        {e.nombre || "Sin nombre"}
                      </p>
                    </div>
                    <div className="shrink-0 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => duplicar(e.id)}
                        disabled={duplicandoId === e.id}
                        aria-label="Duplicar entreno"
                        className="w-8 h-8 rounded-xl flex items-center justify-center active:scale-[0.96] disabled:opacity-40"
                        style={{
                          background: "rgba(255,255,255,0.05)",
                          border: "0.5px solid rgba(255,255,255,0.12)",
                          color: "rgba(255,255,255,0.6)",
                        }}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
                          <rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
                          <path d="M5 15V6a2 2 0 012-2h9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                        </svg>
                      </button>
                      <Link
                        href={`/admin/antifragil/${data.user.id}/entreno/${e.id}`}
                        aria-label="Editar entreno"
                        className="w-8 h-8 rounded-xl flex items-center justify-center active:scale-[0.96]"
                        style={{
                          background: "rgba(255,255,255,0.05)",
                          border: "0.5px solid rgba(255,255,255,0.12)",
                          color: "rgba(255,255,255,0.6)",
                          textDecoration: "none",
                        }}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
                          <path d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L6.832 19.82a4.5 4.5 0 01-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 011.13-1.897L16.863 4.487z" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </Link>
                      <button
                        type="button"
                        onClick={() => borrarEntreno(e.id)}
                        disabled={borrandoId === e.id}
                        aria-label="Borrar entreno"
                        className="w-8 h-8 rounded-xl flex items-center justify-center active:scale-[0.96] disabled:opacity-40"
                        style={{
                          background: "rgba(255,128,128,0.06)",
                          border: "0.5px solid rgba(255,128,128,0.2)",
                          color: "rgba(255,128,128,0.75)",
                        }}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
                          <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>
                      <Link
                        href={`/admin/antifragil/${data.user.id}/entreno/${e.id}/live`}
                        className="ml-1 px-3.5 py-2 rounded-xl text-[10px] font-semibold tracking-widest uppercase transition-colors active:scale-[0.98]"
                        style={{
                          background: "rgba(42,191,191,0.12)",
                          border: "0.5px solid rgba(42,191,191,0.35)",
                          color: "#2abfbf",
                          fontFamily: "var(--font-ui)",
                          textDecoration: "none",
                        }}
                      >
                        Iniciar
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Desplegable>

        {/* Rutina de usuario (secundario) */}
        <Desplegable titulo="Rutina de usuario" contador={rutinaLoading ? "…" : rutinaActiva ? "activa" : "sin rutina"} abierto={rutinaOpen} onToggle={() => setRutinaOpen((v) => !v)}>
          {rutinaLoading ? (
            <div className="rounded-2xl px-6 py-8 flex items-center justify-center" style={GLASS}>
              <div className="w-4 h-4 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" />
            </div>
          ) : rutinaActiva ? (
            <div className="rounded-2xl px-5 py-5 space-y-3" style={GLASS}>
              <div>
                <p className="text-[10px] tracking-[0.18em] uppercase mb-1" style={{ color: "rgba(255,255,255,0.35)", fontFamily: "var(--font-ui)" }}>
                  Rutina activa
                </p>
                <p
                  className="truncate"
                  style={{
                    fontFamily: "var(--font-serif)",
                    fontSize: 20,
                    fontWeight: 400,
                    color: "rgba(255,255,255,0.95)",
                    letterSpacing: "0.01em",
                  }}
                >
                  {rutinaActiva.nombre}
                </p>
              </div>
              <div className="flex gap-2">
                <Link
                  href={`/admin/antifragil/${data.user.id}/rutina/${rutinaActiva.id}`}
                  className="flex-1 text-center py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase active:scale-[0.98]"
                  style={{
                    background: "rgba(42,191,191,0.12)",
                    border: "0.5px solid rgba(42,191,191,0.35)",
                    color: "#2abfbf",
                    fontFamily: "var(--font-ui)",
                    textDecoration: "none",
                  }}
                >
                  Ver / editar rutina
                </Link>
                <Link
                  href={`/admin/antifragil/${data.user.id}/rutina/nueva`}
                  className="flex-1 text-center py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase active:scale-[0.98]"
                  style={{
                    background: "rgba(255,255,255,0.05)",
                    border: "0.5px solid rgba(255,255,255,0.15)",
                    color: "rgba(255,255,255,0.85)",
                    fontFamily: "var(--font-ui)",
                    textDecoration: "none",
                  }}
                >
                  Nueva rutina
                </Link>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl px-5 py-6 text-center space-y-3" style={GLASS}>
              <p style={{ fontSize: 13, color: "rgba(255,255,255,0.45)", fontFamily: "var(--font-ui)", lineHeight: 1.5 }}>
                Este cliente no tiene rutina asignada
              </p>
              <Link
                href={`/admin/antifragil/${data.user.id}/rutina/nueva`}
                className="inline-block px-5 py-2.5 rounded-xl text-[10px] font-semibold tracking-widest uppercase active:scale-[0.98]"
                style={{
                  background: "rgba(42,191,191,0.12)",
                  border: "0.5px solid rgba(42,191,191,0.35)",
                  color: "#2abfbf",
                  fontFamily: "var(--font-ui)",
                  textDecoration: "none",
                }}
              >
                Crear rutina
              </Link>
            </div>
          )}
        </Desplegable>


        </>}
        {tab === "progreso" && <>
        {/* Estadísticas (solo series completadas de sesiones guardadas) */}
        <section>
          <TrainingStats key={data.user.id} endpoint={`/api/admin/antifragil/${data.user.id}/estadisticas`} getToken={getToken} compact />
        </section>

        </>}
        {tab === "historial" && <>
        {/* Historial — único listado consolidado: usuario + admin */}
        <section>
          <div className="flex items-baseline justify-between px-1 mb-3">
            <p style={EYEBROW}>Sesiones guardadas</p>
            <span className="text-[10px] font-mono tabular-nums" style={{ color: "rgba(255,255,255,0.3)", fontFamily: "var(--font-ui)" }}>
              {historialClienteLoading ? "…" : historialCliente.length >= 50 ? "últimas 50" : historialCliente.length}
            </span>
          </div>

          {(
            historialClienteLoading ? (
              <div className="rounded-2xl px-5 py-8 flex items-center justify-center" style={GLASS}>
                <div className="w-4 h-4 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" />
              </div>
            ) : historialCliente.length === 0 ? (
              <div className="rounded-2xl px-5 py-8 text-center" style={GLASS}>
                <p style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", fontFamily: "var(--font-ui)", lineHeight: 1.5 }}>
                  El cliente todavía no ha registrado ninguna sesión
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {historialCliente.slice(0, historialVisibles).map((s) => {
                  const isAdmin = s.origen === "admin";
                  const detailHref = isAdmin
                    ? `/admin/antifragil/${data.user.id}/sesion/${s.id}`
                    : `/rutinas/sesion/${s.id}`;
                  // Título principal: nombre del entreno (admin) o día de rutina (usuario) o "Día libre".
                  const titulo = isAdmin
                    ? (s.entreno_nombre || "Sesión Antifrágil")
                    : (s.dia_nombre || "Día libre");
                  const subtitle = isAdmin ? null : s.rutina_nombre;
                  const tipo = isAdmin ? (s.tipo_resumen ?? "") : "";
                  const meta = isAdmin ? tipoMeta(tipo) : null;
                  return (
                    <div key={s.id} className="rounded-2xl px-4 py-3.5" style={GLASS}>
                      <Link href={detailHref} className="block" style={{ textDecoration: "none" }}>
                        <div className="flex items-center justify-between gap-3 mb-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isAdmin ? (
                              <span
                                className="shrink-0 inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[9px] tracking-[0.2em] uppercase font-semibold"
                                style={{
                                  background: "rgba(42,191,191,0.12)",
                                  border: "0.5px solid rgba(42,191,191,0.4)",
                                  color: "#2abfbf",
                                  fontFamily: "var(--font-ui)",
                                }}
                              >
                                Antifrágil
                              </span>
                            ) : (
                              <span
                                className="shrink-0 inline-flex items-center px-2 py-0.5 rounded text-[9px] tracking-[0.2em] uppercase font-semibold"
                                style={{
                                  background: "rgba(255,255,255,0.04)",
                                  border: "0.5px solid rgba(255,255,255,0.12)",
                                  color: "rgba(255,255,255,0.6)",
                                  fontFamily: "var(--font-ui)",
                                }}
                              >
                                Cliente
                              </span>
                            )}
                            {isAdmin && meta && tipo && (
                              <span
                                className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded text-[9px] tracking-[0.2em] uppercase font-semibold"
                                style={{
                                  background: meta.bg,
                                  border: `0.5px solid ${meta.border}`,
                                  color: meta.color,
                                  fontFamily: "var(--font-ui)",
                                }}
                              >
                                <TipoIcon tipo={tipo} color={meta.color} />
                                {meta.label}
                              </span>
                            )}
                          </div>
                          <span style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em" }}>
                            {formatFecha(s.fecha)}
                          </span>
                        </div>
                        <p className="truncate mb-0.5" style={{ fontSize: 13, color: "rgba(255,255,255,0.85)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em" }}>
                          {titulo}
                        </p>
                        {subtitle && (
                          <p className="truncate" style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", fontFamily: "var(--font-ui)" }}>
                            {subtitle}
                          </p>
                        )}
                      </Link>
                      <div className="flex items-center justify-between gap-3 mt-2">
                        <div className="flex items-center gap-3" style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", fontFamily: "var(--font-ui)", letterSpacing: "0.02em" }}>
                          {s.duracion_minutos != null && <span>{s.duracion_minutos} min</span>}
                          {s.rpe != null && <span>RPE {s.rpe}/10</span>}
                        </div>
                        {isAdmin && s.entreno_id && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => duplicar(s.entreno_id!)}
                              disabled={duplicandoId === s.entreno_id}
                              className="text-[10px] font-semibold tracking-widest uppercase active:scale-[0.97] disabled:opacity-40 px-3 py-1.5 rounded-lg"
                              style={{
                                background: "rgba(42,191,191,0.08)",
                                border: "0.5px solid rgba(42,191,191,0.25)",
                                color: "#2abfbf",
                                fontFamily: "var(--font-ui)",
                              }}
                            >
                              {duplicandoId === s.entreno_id ? "Duplicando…" : "Repetir"}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
                {historialCliente.length > historialVisibles && (
                  <button
                    type="button"
                    onClick={() => setHistorialVisibles((n) => n + HISTORIAL_PASO)}
                    className="w-full py-3 rounded-xl text-[10px] font-semibold tracking-widest uppercase"
                    style={{ background: "rgba(255,255,255,0.04)", border: "0.5px solid rgba(255,255,255,0.12)", color: "rgba(255,255,255,0.7)", fontFamily: "var(--font-ui)" }}
                  >
                    Ver más ({historialCliente.length - historialVisibles})
                  </button>
                )}
              </div>
            )
          )}
        </section>
        </>}
        {tab === "datos" && <>
        {/* Datos personales */}
        {(data.user.peso_kg != null || data.user.altura_cm != null || data.user.fecha_nacimiento || data.user.sexo) && (
          <section>
            <p className="mb-3 px-1" style={EYEBROW}>Datos personales</p>
            <div className="rounded-2xl px-4 py-3 grid grid-cols-2 gap-x-3 gap-y-3" style={GLASS}>
              {data.user.peso_kg != null && (
                <DatoPersonal label="Peso" value={`${data.user.peso_kg} kg`} />
              )}
              {data.user.altura_cm != null && (
                <DatoPersonal label="Altura" value={`${data.user.altura_cm} cm`} />
              )}
              {data.user.fecha_nacimiento && (
                <DatoPersonal label="Nacimiento" value={formatNacimiento(data.user.fecha_nacimiento)} />
              )}
              {data.user.sexo && (
                <DatoPersonal label="Sexo" value={capital(data.user.sexo)} />
              )}
            </div>
          </section>
        )}

        {/* Notas privadas del entrenador */}
        <section>
          <p className="mb-3 px-1" style={EYEBROW}>Notas privadas</p>
          <TrainerNotes userId={data.user.id} getToken={getToken} />
        </section>

        {/* Acceso de asistentes IA (MCP, solo lectura) */}
        <AccesoMcp userId={data.user.id} getToken={getToken} />
        </>}
      </div>
    </div>
  );
}
