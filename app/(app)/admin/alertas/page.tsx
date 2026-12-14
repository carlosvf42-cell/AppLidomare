import { redirect } from "next/navigation";

/**
 * Las alertas y análisis automáticos con IA se retiran de la app.
 * Los datos históricos (injury_risk_assessments) NO se borran; esta ruta
 * solo deja de ofrecer la pantalla y su disparador de análisis.
 */
export default function AlertasRetiradas() {
  redirect("/admin/antifragil");
}
