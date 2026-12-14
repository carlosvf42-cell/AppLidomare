"use client";

import { useEffect, useMemo, useState } from "react";
import type { LoadPoint, TrainingSummary } from "@/lib/stats/training";

/**
 * Estadísticas de entrenamiento a partir de series REALMENTE completadas en
 * sesiones finalizadas. Sin datos no se pinta nada inventado: cada bloque
 * dice "sin datos". El 1RM se etiqueta siempre como estimación.
 *
 * `endpoint`: /api/admin/antifragil/<id>/estadisticas (entrenador) o
 * /api/me/estadisticas (el propio cliente).
 */

const FONT = "var(--font-ui)";
const ACCENT = "#2abfbf";
const MUTED = "rgba(255,255,255,0.45)";
const CARD: React.CSSProperties = {
  background: "rgba(255,255,255,0.04)",
  backdropFilter: "blur(20px) saturate(180%)",
  WebkitBackdropFilter: "blur(20px) saturate(180%)",
  border: "0.5px solid rgba(255,255,255,0.08)",
  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.06), 0 4px 24px rgba(0,0,0,0.4)",
};
const EYEBROW: React.CSSProperties = { fontSize: 10, letterSpacing: "0.25em", textTransform: "uppercase", color: "rgba(42,191,191,0.7)", fontFamily: FONT };
const TH: React.CSSProperties = { fontSize: 9, letterSpacing: "0.14em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)", fontWeight: 500, textAlign: "left", padding: "4px 6px" };
const TD: React.CSSProperties = { fontSize: 12, color: "rgba(255,255,255,0.85)", padding: "5px 6px", fontVariantNumeric: "tabular-nums" };

type Rango = "3m" | "12m" | "todo";
const RANGOS: Array<{ id: Rango; label: string }> = [
  { id: "3m", label: "3 meses" },
  { id: "12m", label: "12 meses" },
  { id: "todo", label: "Todo" },
];

const nf = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });
const num = (n: number) => nf.format(n);

function isoHoy(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function restarMeses(iso: string, m: number): string {
  const [y, mo, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1 - m, d));
  return dt.toISOString().slice(0, 10);
}
function fecha(iso: string): string {
  const d = new Date(iso.slice(0, 10) + "T12:00:00");
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "2-digit" });
}
function mesLabel(ym: string): string {
  const d = new Date(ym + "-15T12:00:00");
  return Number.isNaN(d.getTime()) ? ym : d.toLocaleDateString("es-ES", { month: "long", year: "numeric" });
}
function delta(p: number | null): string {
  if (p == null) return "sin datos del periodo anterior";
  return `${p > 0 ? "+" : ""}${num(p)} %`;
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl px-3 py-3" style={{ background: "rgba(255,255,255,0.03)", border: "0.5px solid rgba(255,255,255,0.07)" }}>
      <p style={{ fontSize: 9, letterSpacing: "0.18em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)", fontFamily: FONT }}>{label}</p>
      <p className="mt-1" style={{ fontSize: 20, color: "rgba(255,255,255,0.95)", fontFamily: FONT, fontVariantNumeric: "tabular-nums" }}>{value}</p>
      {sub && <p className="mt-0.5" style={{ fontSize: 10, color: MUTED, fontFamily: FONT }}>{sub}</p>}
    </div>
  );
}

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <p className="px-1" style={EYEBROW}>{titulo}</p>
      <div className="rounded-2xl px-3 py-3" style={CARD}>{children}</div>
    </section>
  );
}

function SinDatos({ texto = "Sin datos en este periodo." }: { texto?: string }) {
  return <p style={{ fontSize: 12, color: MUTED, fontFamily: FONT }}>{texto}</p>;
}

/** Línea de una sola serie (carga máxima por sesión), con tooltip por punto. */
function EvolucionChart({ puntos }: { puntos: LoadPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const data = puntos.filter((p) => p.top_peso != null);
  if (data.length === 0) return <SinDatos texto="Sin series con peso para este ejercicio." />;
  const W = 320;
  const H = 140;
  const P = { l: 34, r: 10, t: 12, b: 22 };
  const ys = data.map((p) => p.top_peso as number);
  let min = Math.min(...ys);
  let max = Math.max(...ys);
  if (min === max) {
    min -= 5;
    max += 5;
  }
  const pad = (max - min) * 0.1;
  min = Math.max(0, min - pad);
  max += pad;
  const x = (i: number) => (data.length === 1 ? (P.l + W - P.r) / 2 : P.l + (i * (W - P.l - P.r)) / (data.length - 1));
  const y = (v: number) => P.t + (1 - (v - min) / (max - min)) * (H - P.t - P.b);
  const path = data.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.top_peso as number).toFixed(1)}`).join(" ");
  const ticks = [min, (min + max) / 2, max];
  const h = hover != null ? data[hover] : null;
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label={`Evolución de la carga máxima por sesión: ${data.map((p) => `${fecha(p.fecha)} ${num(p.top_peso as number)} kg`).join("; ")}`}
        onMouseLeave={() => setHover(null)}
      >
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} stroke="rgba(255,255,255,0.06)" strokeWidth={1} />
            <text x={P.l - 6} y={y(t) + 3} textAnchor="end" fontSize={9} fill="rgba(255,255,255,0.4)">{num(Math.round(t))}</text>
          </g>
        ))}
        <text x={P.l} y={H - 6} fontSize={9} fill="rgba(255,255,255,0.4)">{fecha(data[0].fecha)}</text>
        {data.length > 1 && <text x={W - P.r} y={H - 6} fontSize={9} textAnchor="end" fill="rgba(255,255,255,0.4)">{fecha(data[data.length - 1].fecha)}</text>}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={P.t} y2={H - P.b} stroke="rgba(255,255,255,0.2)" strokeWidth={1} />}
        <path d={path} fill="none" stroke={ACCENT} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {data.map((p, i) => (
          <g key={p.sesion_id}>
            <circle cx={x(i)} cy={y(p.top_peso as number)} r={hover === i ? 5 : 4} fill={ACCENT} stroke="#080808" strokeWidth={2} />
            <rect
              x={x(i) - 12}
              y={P.t}
              width={24}
              height={H - P.t - P.b}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
              onTouchStart={() => setHover(i)}
              onFocus={() => setHover(i)}
              tabIndex={0}
              aria-label={`${fecha(p.fecha)}: ${num(p.top_peso as number)} kg × ${p.top_reps}`}
            />
          </g>
        ))}
      </svg>
      {h && (
        <div className="absolute top-0 right-0 rounded-lg px-2 py-1" style={{ background: "rgba(10,10,10,0.95)", border: "0.5px solid rgba(255,255,255,0.15)", fontFamily: FONT, fontSize: 11, color: "rgba(255,255,255,0.9)" }}>
          {fecha(h.fecha)} · {num(h.top_peso as number)} kg × {h.top_reps}
          {h.rm_estimado != null && <span style={{ color: MUTED }}> · 1RM est. {num(h.rm_estimado)}</span>}
        </div>
      )}
    </div>
  );
}

export default function TrainingStats({ endpoint, getToken, compact = false }: { endpoint: string; getToken: () => Promise<string | null>; compact?: boolean }) {
  const [rango, setRango] = useState<Rango>(compact ? "todo" : "3m");
  const [data, setData] = useState<TrainingSummary | null>(null);
  const [estado, setEstado] = useState<"cargando" | "ok" | "error">("cargando");
  const [reintento, setReintento] = useState(0);
  const [ejercicio, setEjercicio] = useState<string>("");
  const [evolucion, setEvolucion] = useState<LoadPoint[] | null>(null);
  const [verTabla, setVerTabla] = useState(false);

  const params = useMemo(() => {
    const hoy = isoHoy();
    const qs = new URLSearchParams();
    if (rango === "3m") qs.set("desde", restarMeses(hoy, 3));
    if (rango === "12m") qs.set("desde", restarMeses(hoy, 12));
    if (rango !== "todo") qs.set("hasta", hoy);
    return qs;
  }, [rango]);

  useEffect(() => {
    let vivo = true;
    (async () => {
      setEstado("cargando");
      try {
        const token = await getToken();
        const res = await fetch(`${endpoint}?${params}`, { headers: { Authorization: `Bearer ${token ?? ""}` } });
        const j = await res.json().catch(() => null);
        if (!vivo) return;
        if (!res.ok || !j) throw new Error();
        setData(j as TrainingSummary);
        setEstado("ok");
      } catch {
        if (vivo) setEstado("error");
      }
    })();
    return () => {
      vivo = false;
    };
  }, [endpoint, params, getToken, reintento]);

  // Ejercicio por defecto: el más entrenado del periodo.
  const ejercicioActivo = useMemo(() => {
    if (!data?.prs.length) return "";
    if (ejercicio && data.prs.some((p) => p.ejercicio_id === ejercicio)) return ejercicio;
    return [...data.prs].sort((a, b) => b.series_totales - a.series_totales)[0].ejercicio_id;
  }, [data, ejercicio]);
  const prActivo = data?.prs.find(p => p.ejercicio_id === ejercicioActivo);

  useEffect(() => {
    if (!ejercicioActivo) return;
    let vivo = true;
    (async () => {
      setEvolucion(null);
      try {
        const token = await getToken();
        const qs = new URLSearchParams(params);
        qs.set("ejercicio", ejercicioActivo);
        const res = await fetch(`${endpoint}?${qs}`, { headers: { Authorization: `Bearer ${token ?? ""}` } });
        const j = await res.json().catch(() => null);
        if (vivo && res.ok && j) setEvolucion((j.evolucion ?? []) as LoadPoint[]);
      } catch {
        /* el bloque muestra "sin datos" */
      }
    })();
    return () => {
      vivo = false;
    };
  }, [endpoint, params, getToken, ejercicioActivo]);

  const semanas = useMemo(() => (data ? [...data.semanas].sort((a, b) => b.semana.localeCompare(a.semana)).slice(0, 8) : []), [data]);
  const frecuencia = useMemo(() => {
    if (!data || data.semanas.length === 0) return null;
    const first = data.rango.desde ?? data.semanas[0].semana;
    const last = data.rango.hasta ?? isoHoy();
    const dias = Math.max(7, (Date.parse(last) - Date.parse(first)) / 86400000 + 1);
    return data.totales.sesiones / (dias / 7);
  }, [data]);

  // Ejercicio elegido: récord, 1RM estimado, última vez y evolución.
  // En la ficha del entrenador (compact) va la primera, con todo visible.
  const seccionEjercicio = (data: TrainingSummary) => (
    <Seccion titulo={compact ? "Ejercicio" : "Evolución de carga"}>
              {data.prs.length === 0 ? (
                <SinDatos />
              ) : (
                <div className="space-y-2">
                  <label className="sr-only" htmlFor="stats-ejercicio">Ejercicio</label>
                  <select
                    id="stats-ejercicio"
                    value={ejercicioActivo}
                    onChange={(e) => setEjercicio(e.target.value)}
                    className="w-full bg-[#111] border border-[#1e1e1e] rounded-lg px-3 py-2 text-[#f0f0f0] text-xs outline-none focus:border-[#2abfbf]"
                  >
                    {data.prs.map((p) => <option key={p.ejercicio_id} value={p.ejercicio_id}>{p.nombre}</option>)}
                  </select>
                  {compact && prActivo && <div className="space-y-2 py-2">
                    <Tile label={rango === "todo" ? "Récord histórico" : "Mejor serie del periodo"} value={prActivo.mejor_peso ? `${num(prActivo.mejor_peso.peso)} kg × ${prActivo.mejor_peso.reps}` : "—"} sub={prActivo.mejor_peso ? fecha(prActivo.mejor_peso.fecha) : "Sin carga registrada"} />
                    <div className="grid grid-cols-3 gap-2">
                      <Tile label="1RM est." value={prActivo.rm_estimado ? `~${num(prActivo.rm_estimado.valor)}` : "—"} sub="kg · Epley" />
                      <Tile label="Series" value={num(prActivo.series_totales)} />
                      <Tile label="Última vez" value={fecha(prActivo.ultima_fecha)} />
                    </div>
                  </div>}
                  <p style={{ fontSize: 10, color: MUTED, fontFamily: FONT }}>Carga máxima por sesión (kg)</p>
                  {evolucion == null ? (
                    <div className="flex justify-center py-6"><div className="w-4 h-4 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" /></div>
                  ) : (
                    <>
                      <EvolucionChart puntos={evolucion} />
                      {!compact && (
                        <button type="button" onClick={() => setVerTabla((v) => !v)} className="text-[10px] tracking-widest uppercase" style={{ color: ACCENT, fontFamily: FONT }}>
                          {verTabla ? "Ocultar tabla" : "Ver como tabla"}
                        </button>
                      )}
                      {compact && <p className="pt-2" style={{ fontSize: 10, color: MUTED, fontFamily: FONT }}>Historial del ejercicio</p>}
                      {(compact || verTabla) && (
                        <table className="w-full" style={{ fontFamily: FONT, borderCollapse: "collapse" }}>
                          <thead><tr><th style={TH}>Fecha</th><th style={TH}>Top</th><th style={TH}>Series</th><th style={TH}>Volumen</th><th style={TH}>1RM est.</th></tr></thead>
                          <tbody>
                            {evolucion.map((p) => (
                              <tr key={p.sesion_id}>
                                <td style={TD}>{fecha(p.fecha)}</td>
                                <td style={TD}>{p.top_peso != null ? `${num(p.top_peso)}×${p.top_reps}` : "—"}</td>
                                <td style={TD}>{p.series}</td>
                                <td style={TD}>{num(p.volumen)}</td>
                                <td style={{ ...TD, color: MUTED }}>{p.rm_estimado != null ? `~${num(p.rm_estimado)}` : "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </>
                  )}
                </div>
              )}
            </Seccion>
  );

  return (
    <div className="space-y-5">
      <div className="flex gap-1.5" role="radiogroup" aria-label="Periodo">
        {RANGOS.map((r) => (
          <button
            key={r.id}
            type="button"
            role="radio"
            aria-checked={rango === r.id}
            onClick={() => setRango(r.id)}
            className="flex-1 py-2 rounded-xl text-[10px] font-semibold tracking-widest uppercase"
            style={{
              background: rango === r.id ? "rgba(42,191,191,0.14)" : "rgba(255,255,255,0.03)",
              border: `0.5px solid ${rango === r.id ? "rgba(42,191,191,0.5)" : "rgba(255,255,255,0.1)"}`,
              color: rango === r.id ? ACCENT : "rgba(255,255,255,0.6)",
              fontFamily: FONT,
            }}
          >
            {r.label}
          </button>
        ))}
      </div>

      {estado === "cargando" && !data && (
        <div className="flex justify-center py-8"><div className="w-4 h-4 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" /></div>
      )}
      {estado === "error" && (
        <p className="text-xs px-1" style={{ color: "#ffb080", fontFamily: FONT }}>
          No se pudieron cargar las estadísticas. <button type="button" className="underline" onClick={() => setReintento((n) => n + 1)}>Reintentar</button>
        </p>
      )}

      {data && (
        <div className="space-y-5" style={{ opacity: estado === "cargando" ? 0.6 : 1 }}>
          {compact ? (
            <>
              {/* Ficha del entrenador: todo visible, en vertical. */}
              {seccionEjercicio(data)}

          <Seccion titulo="Récords por ejercicio">
            {data.prs.length === 0 ? (
              <SinDatos />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full" style={{ fontFamily: FONT, borderCollapse: "collapse" }}>
                    <thead><tr><th style={TH}>Ejercicio</th><th style={TH}>Mejor serie</th><th style={TH}>1RM est.*</th></tr></thead>
                    <tbody>
                      {data.prs.map((p) => (
                        <tr key={p.ejercicio_id} style={{ borderTop: "0.5px solid rgba(255,255,255,0.05)" }}>
                          <td style={TD}>{p.nombre}</td>
                          <td style={TD}>
                            {p.mejor_peso ? (
                              <>
                                {num(p.mejor_peso.peso)} kg × {p.mejor_peso.reps}
                                <span style={{ display: "block", fontSize: 10, color: MUTED }}>{fecha(p.mejor_peso.fecha)}</span>
                              </>
                            ) : "—"}
                          </td>
                          <td style={{ ...TD, color: MUTED }}>{p.rm_estimado ? `~${num(p.rm_estimado.valor)} kg` : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2" style={{ fontSize: 10, color: MUTED, fontFamily: FONT, lineHeight: 1.4 }}>
                  * Estimación con la fórmula de Epley a partir de series de 1–12 repeticiones. No es un 1RM medido.
                </p>
              </>
            )}
          </Seccion>

          <Seccion titulo="Volumen de entrenamiento">
            <div className="grid grid-cols-2 gap-2 pb-3">
              <Tile label="Sesiones" value={num(data.totales.sesiones)} sub={frecuencia != null ? `${num(frecuencia)} por semana` : undefined} />
              <Tile label="Series" value={num(data.totales.series)} />
              <Tile label="Volumen" value={`${num(data.totales.volumen)} kg`} sub="peso × reps, series hechas" />
              <Tile label="Peso corporal" value={data.peso_corporal != null ? `${num(data.peso_corporal)} kg` : "—"} sub={data.peso_corporal != null ? "último dato del perfil" : "sin dato"} />
            </div>
            <p className="pb-1" style={{ fontSize: 10, color: MUTED, fontFamily: FONT }}>Series por semana y grupo muscular</p>
            {semanas.length === 0 ? (
              <SinDatos />
            ) : (
              <ul className="space-y-2" style={{ fontFamily: FONT }}>
                {semanas.map((w) => (
                  <li key={w.semana} style={{ borderTop: "0.5px solid rgba(255,255,255,0.05)", paddingTop: 6 }}>
                    <div className="flex justify-between" style={{ fontSize: 12, color: "rgba(255,255,255,0.85)" }}>
                      <span>Semana del {fecha(w.semana)}</span>
                      <span style={{ fontVariantNumeric: "tabular-nums" }}>{w.sesiones} ses. · {w.series} series · {num(w.volumen)} kg</span>
                    </div>
                    <p style={{ fontSize: 11, color: MUTED, marginTop: 2 }}>
                      {Object.entries(w.series_por_grupo).sort((a, b) => b[1] - a[1]).map(([g, n]) => `${g} ${n}`).join(" · ") || "—"}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Seccion>

          <Seccion titulo="Distribución muscular">
            {data.distribucion.length === 0 ? (
              <SinDatos />
            ) : (
              <ul className="space-y-1.5" style={{ fontFamily: FONT }}>
                {data.distribucion.map((d) => (
                  <li key={d.grupo}>
                    <div className="flex justify-between" style={{ fontSize: 11, color: "rgba(255,255,255,0.8)" }}>
                      <span>{d.grupo}</span>
                      <span style={{ fontVariantNumeric: "tabular-nums", color: MUTED }}>{d.series} series · {num(d.pct)} %</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full" style={{ background: "rgba(255,255,255,0.06)" }}>
                      <div className="h-1.5 rounded-full" style={{ width: `${Math.max(2, d.pct)}%`, background: ACCENT }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Seccion>

          <Seccion titulo="Últimos 28 días vs. 28 anteriores">
            {data.comparativa.actual.sesiones === 0 && data.comparativa.anterior.sesiones === 0 ? (
              <SinDatos />
            ) : (
              <table className="w-full" style={{ fontFamily: FONT, borderCollapse: "collapse" }}>
                <thead>
                  <tr><th style={TH}></th><th style={TH}>Actual</th><th style={TH}>Anterior</th><th style={TH}>Cambio</th></tr>
                </thead>
                <tbody>
                  <tr><td style={TD}>Sesiones</td><td style={TD}>{data.comparativa.actual.sesiones}</td><td style={TD}>{data.comparativa.anterior.sesiones}</td><td style={TD}>—</td></tr>
                  <tr><td style={TD}>Series</td><td style={TD}>{data.comparativa.actual.series}</td><td style={TD}>{data.comparativa.anterior.series}</td><td style={{ ...TD, color: MUTED }}>{delta(data.comparativa.delta_series_pct)}</td></tr>
                  <tr><td style={TD}>Volumen</td><td style={TD}>{num(data.comparativa.actual.volumen)}</td><td style={TD}>{num(data.comparativa.anterior.volumen)}</td><td style={{ ...TD, color: MUTED }}>{delta(data.comparativa.delta_volumen_pct)}</td></tr>
                </tbody>
              </table>
            )}
          </Seccion>

          <Seccion titulo="Resumen mensual">
            {data.meses.length === 0 ? (
              <SinDatos />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full" style={{ fontFamily: FONT, borderCollapse: "collapse" }}>
                    <thead><tr><th style={TH}>Mes</th><th style={TH}>Ses.</th><th style={TH}>Series</th><th style={TH}>Volumen</th><th style={TH}>PRs</th><th style={TH}>RPE</th><th style={TH}>Min</th></tr></thead>
                    <tbody>
                      {data.meses.map((m) => (
                        <tr key={m.mes} style={{ borderTop: "0.5px solid rgba(255,255,255,0.05)" }}>
                          <td style={{ ...TD, textTransform: "capitalize" }}>{mesLabel(m.mes)}</td>
                          <td style={TD}>{m.sesiones}</td>
                          <td style={TD}>{m.series}</td>
                          <td style={TD}>{num(m.volumen)}</td>
                          <td style={TD}>{m.prs}</td>
                          <td style={TD}>{m.rpe_medio != null ? num(m.rpe_medio) : "—"}</td>
                          <td style={TD}>{m.duracion_media != null ? num(m.duracion_media) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2" style={{ fontSize: 10, color: MUTED, fontFamily: FONT, lineHeight: 1.4 }}>
                  PRs: veces que se superó el mejor peso previo de un ejercicio dentro del periodo elegido.
                </p>
              </>
            )}
          </Seccion>
            </>
          ) : (
            <>
          <div className="grid grid-cols-2 gap-2">
            <Tile label="Sesiones" value={num(data.totales.sesiones)} sub={frecuencia != null ? `${num(frecuencia)} por semana` : undefined} />
            <Tile label="Series" value={num(data.totales.series)} />
            <Tile label="Volumen" value={`${num(data.totales.volumen)} kg`} sub="peso × reps, series hechas" />
            <Tile label="Peso corporal" value={data.peso_corporal != null ? `${num(data.peso_corporal)} kg` : "—"} sub={data.peso_corporal != null ? "último dato del perfil" : "sin dato"} />
          </div>

          <Seccion titulo="Últimos 28 días vs. 28 anteriores">
            {data.comparativa.actual.sesiones === 0 && data.comparativa.anterior.sesiones === 0 ? (
              <SinDatos />
            ) : (
              <table className="w-full" style={{ fontFamily: FONT, borderCollapse: "collapse" }}>
                <thead>
                  <tr><th style={TH}></th><th style={TH}>Actual</th><th style={TH}>Anterior</th><th style={TH}>Cambio</th></tr>
                </thead>
                <tbody>
                  <tr><td style={TD}>Sesiones</td><td style={TD}>{data.comparativa.actual.sesiones}</td><td style={TD}>{data.comparativa.anterior.sesiones}</td><td style={TD}>—</td></tr>
                  <tr><td style={TD}>Series</td><td style={TD}>{data.comparativa.actual.series}</td><td style={TD}>{data.comparativa.anterior.series}</td><td style={{ ...TD, color: MUTED }}>{delta(data.comparativa.delta_series_pct)}</td></tr>
                  <tr><td style={TD}>Volumen</td><td style={TD}>{num(data.comparativa.actual.volumen)}</td><td style={TD}>{num(data.comparativa.anterior.volumen)}</td><td style={{ ...TD, color: MUTED }}>{delta(data.comparativa.delta_volumen_pct)}</td></tr>
                </tbody>
              </table>
            )}
          </Seccion>

          <Seccion titulo="Récords por ejercicio">
            {data.prs.length === 0 ? (
              <SinDatos />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full" style={{ fontFamily: FONT, borderCollapse: "collapse" }}>
                    <thead><tr><th style={TH}>Ejercicio</th><th style={TH}>Mejor serie</th><th style={TH}>1RM est.*</th></tr></thead>
                    <tbody>
                      {data.prs.map((p) => (
                        <tr key={p.ejercicio_id} style={{ borderTop: "0.5px solid rgba(255,255,255,0.05)" }}>
                          <td style={TD}>{p.nombre}</td>
                          <td style={TD}>
                            {p.mejor_peso ? (
                              <>
                                {num(p.mejor_peso.peso)} kg × {p.mejor_peso.reps}
                                <span style={{ display: "block", fontSize: 10, color: MUTED }}>{fecha(p.mejor_peso.fecha)}</span>
                              </>
                            ) : "—"}
                          </td>
                          <td style={{ ...TD, color: MUTED }}>{p.rm_estimado ? `~${num(p.rm_estimado.valor)} kg` : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2" style={{ fontSize: 10, color: MUTED, fontFamily: FONT, lineHeight: 1.4 }}>
                  * Estimación con la fórmula de Epley a partir de series de 1–12 repeticiones. No es un 1RM medido.
                </p>
              </>
            )}
          </Seccion>

          {seccionEjercicio(data)}

          <Seccion titulo="Series por semana y grupo muscular">
            {semanas.length === 0 ? (
              <SinDatos />
            ) : (
              <ul className="space-y-2" style={{ fontFamily: FONT }}>
                {semanas.map((w) => (
                  <li key={w.semana} style={{ borderTop: "0.5px solid rgba(255,255,255,0.05)", paddingTop: 6 }}>
                    <div className="flex justify-between" style={{ fontSize: 12, color: "rgba(255,255,255,0.85)" }}>
                      <span>Semana del {fecha(w.semana)}</span>
                      <span style={{ fontVariantNumeric: "tabular-nums" }}>{w.sesiones} ses. · {w.series} series · {num(w.volumen)} kg</span>
                    </div>
                    <p style={{ fontSize: 11, color: MUTED, marginTop: 2 }}>
                      {Object.entries(w.series_por_grupo).sort((a, b) => b[1] - a[1]).map(([g, n]) => `${g} ${n}`).join(" · ") || "—"}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Seccion>

          <Seccion titulo="Distribución muscular">
            {data.distribucion.length === 0 ? (
              <SinDatos />
            ) : (
              <ul className="space-y-1.5" style={{ fontFamily: FONT }}>
                {data.distribucion.map((d) => (
                  <li key={d.grupo}>
                    <div className="flex justify-between" style={{ fontSize: 11, color: "rgba(255,255,255,0.8)" }}>
                      <span>{d.grupo}</span>
                      <span style={{ fontVariantNumeric: "tabular-nums", color: MUTED }}>{d.series} series · {num(d.pct)} %</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full" style={{ background: "rgba(255,255,255,0.06)" }}>
                      <div className="h-1.5 rounded-full" style={{ width: `${Math.max(2, d.pct)}%`, background: ACCENT }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Seccion>

          <Seccion titulo="Resumen mensual">
            {data.meses.length === 0 ? (
              <SinDatos />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full" style={{ fontFamily: FONT, borderCollapse: "collapse" }}>
                    <thead><tr><th style={TH}>Mes</th><th style={TH}>Ses.</th><th style={TH}>Series</th><th style={TH}>Volumen</th><th style={TH}>PRs</th><th style={TH}>RPE</th><th style={TH}>Min</th></tr></thead>
                    <tbody>
                      {data.meses.map((m) => (
                        <tr key={m.mes} style={{ borderTop: "0.5px solid rgba(255,255,255,0.05)" }}>
                          <td style={{ ...TD, textTransform: "capitalize" }}>{mesLabel(m.mes)}</td>
                          <td style={TD}>{m.sesiones}</td>
                          <td style={TD}>{m.series}</td>
                          <td style={TD}>{num(m.volumen)}</td>
                          <td style={TD}>{m.prs}</td>
                          <td style={TD}>{m.rpe_medio != null ? num(m.rpe_medio) : "—"}</td>
                          <td style={TD}>{m.duracion_media != null ? num(m.duracion_media) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2" style={{ fontSize: 10, color: MUTED, fontFamily: FONT, lineHeight: 1.4 }}>
                  PRs: veces que se superó el mejor peso previo de un ejercicio dentro del periodo elegido.
                </p>
              </>
            )}
          </Seccion>
            </>
          )}
        </div>
      )}
    </div>
  );
}
