"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Logo from "@/components/Logo";
import { createClient } from "@/lib/supabase/client";
import { destinationForOtp, planConfirm, type ConfirmPlan, type OtpType } from "@/lib/auth/links";

type View =
  | { k: "checking" }
  | { k: "ready"; type: OtpType; tokenHash: string }
  | { k: "working" }
  | { k: "already"; dest: string }
  | { k: "failed"; reason: "expired" | "invalid" | "device"; type: OtpType | null };

const BTN =
  "w-full bg-[#2abfbf] text-[#080808] font-semibold text-sm tracking-widest uppercase py-4 rounded-lg mt-2 hover:bg-[#25aaaa] active:bg-[#20959e] transition-colors disabled:opacity-50";

export default function ConfirmPage() {
  const router = useRouter();
  const [view, setView] = useState<View>({ k: "checking" });
  const [recoverEmail, setRecoverEmail] = useState("");
  const [recoverMsg, setRecoverMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const plan: ConfirmPlan = planConfirm(window.location.href);
    const supabase = createClient();
    // Quita tokens de la barra de direcciones/historial cuanto antes.
    window.history.replaceState(null, "", "/auth/confirm");

    (async () => {
      if (plan.kind === "otp") {
        if (!cancelled) setView({ k: "ready", type: plan.type, tokenHash: plan.tokenHash });
        return;
      }
      if (plan.kind === "implicit") {
        const { error } = await supabase.auth.setSession({ access_token: plan.accessToken, refresh_token: plan.refreshToken });
        if (cancelled) return;
        if (error) return setView({ k: "failed", reason: "expired", type: plan.type });
        router.replace(plan.type ? destinationForOtp(plan.type) : "/");
        return;
      }
      if (plan.kind === "pkce") {
        const { error } = await supabase.auth.exchangeCodeForSession(plan.code);
        if (cancelled) return;
        if (error) return setView({ k: "failed", reason: "device", type: plan.type });
        router.replace(plan.type ? destinationForOtp(plan.type) : "/");
        return;
      }
      if (plan.kind === "error") {
        if (!cancelled) setView({ k: "failed", reason: plan.reason, type: plan.type });
        return;
      }
      const { data } = await supabase.auth.getUser();
      if (cancelled) return;
      router.replace(data.user ? "/" : "/login");
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function continuar() {
    if (view.k !== "ready") return;
    const { type, tokenHash } = view;
    setView({ k: "working" });
    const supabase = createClient();
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: type as "invite" | "recovery" | "magiclink" | "signup" | "email" | "email_change" });
    if (!error) {
      router.replace(destinationForOtp(type));
      return;
    }
    // Doble toque / enlace ya usado pero con sesión válida en este navegador.
    const { data } = await supabase.auth.getUser();
    if (data.user) {
      setView({ k: "already", dest: type === "recovery" ? destinationForOtp("recovery") : "/" });
      return;
    }
    setView({ k: "failed", reason: "expired", type });
  }

  async function pedirRecuperacion(e: React.FormEvent) {
    e.preventDefault();
    setRecoverMsg(null);
    try {
      const res = await fetch("/api/auth/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: recoverEmail }),
      });
      const j = await res.json().catch(() => ({}));
      setRecoverMsg(j.message ?? "Si el email está registrado, recibirás un enlace.");
    } catch {
      setRecoverMsg("No se pudo conectar. Inténtalo de nuevo.");
    }
  }

  if (view.k === "checking" || view.k === "working") {
    return (
      <div className="min-h-screen bg-[#080808] flex items-center justify-center">
        <div className="w-5 h-5 border border-[#2abfbf] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="relative min-h-screen flex flex-col overflow-hidden" style={{ background: "#080808" }}>
      <div className="flex-1 flex items-center justify-center px-8 pt-20 pb-8">
        <Logo className="w-full max-w-[280px]" />
      </div>
      <div className="bg-[#080808] px-6 pt-8 pb-14 max-w-sm mx-auto w-full">
        {view.k === "ready" && (
          <>
            <h1 className="text-[#f0f0f0] text-xl font-light text-center mb-1">
              {view.type === "invite" ? "Bienvenido a Lidomare" : view.type === "recovery" ? "Cambiar contraseña" : "Acceder"}
            </h1>
            <p className="text-[#888] text-xs tracking-[0.15em] text-center mb-8">Pulsa para continuar de forma segura</p>
            <button type="button" className={BTN} onClick={continuar}>
              Continuar
            </button>
          </>
        )}

        {view.k === "already" && (
          <>
            <p className="text-[#f0f0f0] text-sm text-center mb-6" role="status">
              Este enlace ya se usó, pero tu sesión sigue activa.
            </p>
            <button type="button" className={BTN} onClick={() => router.replace(view.dest)}>
              Continuar
            </button>
          </>
        )}

        {view.k === "failed" && (
          <>
            <p className="text-[#f0a0a0] text-sm text-center mb-2" role="alert">
              {view.reason === "device"
                ? "Este enlace debe abrirse en el mismo navegador donde se pidió."
                : view.type === "invite"
                ? "La invitación ha caducado o ya se usó."
                : "El enlace ha caducado o ya se usó."}
            </p>
            <p className="text-[#888] text-xs text-center mb-8 leading-relaxed">
              {view.type === "invite"
                ? "Si ya creaste tu contraseña, entra con ella. Si no, pide a tu entrenador que te reenvíe la invitación."
                : "Pide un enlace nuevo aquí; funcionará en cualquier dispositivo."}
            </p>
            {view.type !== "invite" && (
              <form onSubmit={pedirRecuperacion} className="space-y-3">
                <input
                  type="email"
                  required
                  value={recoverEmail}
                  onChange={(e) => setRecoverEmail(e.target.value)}
                  placeholder="Tu email"
                  autoComplete="email"
                  className="w-full bg-[#141414] border border-[#222] rounded-lg px-4 py-3.5 text-[#f0f0f0] placeholder-[#444] text-sm outline-none focus:border-[#2abfbf] transition-colors"
                />
                <button type="submit" className={BTN}>
                  Enviar enlace nuevo
                </button>
                {recoverMsg && (
                  <p className="text-[#2abfbf] text-xs text-center" role="status">
                    {recoverMsg}
                  </p>
                )}
              </form>
            )}
            <button
              type="button"
              onClick={() => router.replace("/login")}
              className="w-full text-[#888] text-xs tracking-[0.15em] uppercase py-4 mt-2"
            >
              Ir al inicio de sesión
            </button>
          </>
        )}
      </div>
    </div>
  );
}
