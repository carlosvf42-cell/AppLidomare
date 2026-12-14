import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { roleOf } from "@/lib/auth/guards";

/**
 * Puerta de rol en servidor para todo /admin/*. Las páginas son de
 * cliente y antes solo comprobaban el rol con getSession() en el
 * navegador; aquí se valida el usuario con GoTrue antes de renderizar.
 * (Los datos se siguen protegiendo en cada ruta /api/admin/*.)
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (roleOf(user.email) !== "trainer") redirect("/");
  return <>{children}</>;
}
