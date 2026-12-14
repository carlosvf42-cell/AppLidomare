import { NextResponse, type NextRequest } from "next/server";
import { deny, isUuid, requireTrainer, roleOf } from "@/lib/auth/guards";

/** Listado de accesos (pestaña Clientes). Solo entrenadores. */
export async function GET(request: NextRequest) {
  const auth = await requireTrainer(request);
  if (!auth.ok) return auth.response;
  const db = auth.value.db;
  try {
    const all: Array<{ id: string; email?: string; last_sign_in_at?: string | null; created_at: string; email_confirmed_at?: string | null; invited_at?: string | null; user_metadata?: Record<string, unknown> }> = [];
    for (let page = 1; page <= 50; page++) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) return NextResponse.json({ error: "No se pudo listar usuarios" }, { status: 500 });
      all.push(...(data?.users ?? []));
      if ((data?.users ?? []).length < 1000) break;
    }
    const { data: profiles } = await db.from("user_profiles").select("user_id, is_antifragil");
    const profileMap = new Map<string, boolean>(
      ((profiles ?? []) as Array<{ user_id: string; is_antifragil: boolean | null }>).map((p) => [p.user_id, !!p.is_antifragil])
    );
    const users = all.map((u) => ({
      id: u.id,
      email: u.email,
      last_sign_in_at: u.last_sign_in_at ?? null,
      created_at: u.created_at,
      // Invitación pendiente: nunca confirmó el email ni entró.
      pending: !u.email_confirmed_at && !u.last_sign_in_at,
      full_name: (u.user_metadata?.full_name as string | undefined) ?? null,
      is_antifragil: profileMap.get(u.id) ?? false,
      is_trainer: roleOf(u.email) === "trainer",
    }));
    return NextResponse.json({ users }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Error desconocido" }, { status: 500 });
  }
}

/** Alta/baja de la marca Antifrágil de un usuario EXISTENTE (no entrenador). */
export async function PATCH(request: NextRequest) {
  const auth = await requireTrainer(request);
  if (!auth.ok) return auth.response;
  const db = auth.value.db;
  let body: { id?: unknown; is_antifragil?: unknown };
  try {
    body = await request.json();
  } catch {
    return deny(400, "JSON no válido").response;
  }
  if (!isUuid(body.id) || typeof body.is_antifragil !== "boolean") {
    return deny(400, "id (uuid) e is_antifragil (boolean) requeridos").response;
  }
  const { data: target, error: uErr } = await db.auth.admin.getUserById(body.id);
  if (uErr || !target?.user) return deny(404, "Usuario no encontrado").response;
  if (roleOf(target.user.email) === "trainer") return deny(409, "No se puede marcar a un entrenador como cliente").response;

  const { error } = await db
    .from("user_profiles")
    .upsert({ user_id: body.id, is_antifragil: body.is_antifragil, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) return NextResponse.json({ error: "No se pudo actualizar" }, { status: 500 });
  return NextResponse.json({ ok: true });
}

/**
 * Elimina un acceso. Protegido: ni a uno mismo ni a otro entrenador.
 * (Borrar un usuario de Auth puede arrastrar sus datos por FK: la UI
 * recomienda quitar la marca Antifrágil en su lugar.)
 */
export async function DELETE(request: NextRequest) {
  const auth = await requireTrainer(request);
  if (!auth.ok) return auth.response;
  const db = auth.value.db;
  let body: { id?: unknown };
  try {
    body = await request.json();
  } catch {
    return deny(400, "JSON no válido").response;
  }
  if (!isUuid(body.id)) return deny(400, "ID requerido").response;
  if (body.id === auth.value.user.id) return deny(409, "No puedes eliminar tu propio acceso").response;
  const { data: target } = await db.auth.admin.getUserById(body.id);
  if (!target?.user) return deny(404, "Usuario no encontrado").response;
  if (roleOf(target.user.email) === "trainer") return deny(409, "No se puede eliminar a un entrenador").response;
  // Sin borrar histórico: con sesiones registradas no se elimina el acceso.
  const { data: hist } = await db.from("sesiones").select("id").eq("user_id", body.id).limit(1);
  if ((hist ?? []).length > 0) {
    return deny(409, "Tiene entrenos registrados: quita la marca Antifrágil en lugar de eliminar el acceso.").response;
  }
  const { error } = await db.auth.admin.deleteUser(body.id);
  if (error) return NextResponse.json({ error: "No se pudo eliminar" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
