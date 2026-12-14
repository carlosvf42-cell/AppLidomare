"use client";

import { useCallback } from "react";
import { createBrowserClient } from "@supabase/ssr";
import TrainingStats from "@/components/antifragil/TrainingStats";

/** Estadísticas del propio usuario: /api/me/estadisticas con su token (RLS). */
export default function MisEstadisticas() {
  const getToken = useCallback(async () => {
    const supabase = createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }, []);
  return <TrainingStats endpoint="/api/me/estadisticas" getToken={getToken} />;
}
