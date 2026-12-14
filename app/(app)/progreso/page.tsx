import ProgresoSection from "@/components/ProgresoSection";
import MisEstadisticas from "@/components/MisEstadisticas";

export const metadata = { title: "Progreso · Lidomare" };

export default function ProgresoPage() {
  return (
    <div className="min-h-screen pt-14 pb-[calc(80px+env(safe-area-inset-bottom))]">
      <div className="px-5 pb-2">
        <p style={{ fontSize: 10, letterSpacing: "0.25em", textTransform: "uppercase", color: "rgba(42,191,191,0.7)", fontFamily: "var(--font-ui)" }}>
          Tu entrenamiento
        </p>
        <h1 style={{ fontFamily: "var(--font-serif)", fontSize: "1.75rem", fontWeight: 400, lineHeight: 1.1, color: "rgba(255,255,255,0.95)" }}>
          Progreso
        </h1>
      </div>
      <div className="px-4 pt-4 pb-6">
        <MisEstadisticas />
      </div>
      <ProgresoSection />
    </div>
  );
}
