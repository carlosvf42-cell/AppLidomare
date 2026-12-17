import { isUuid, requireUser } from "@/lib/auth/guards";
import { mcpConfig, puedeImportar } from "@/lib/mcp/config";
import { createServiceClient } from "@/lib/supabase/admin";

const send = (body: unknown, status=200) => Response.json(body,{status,headers:{"cache-control":"no-store"}});
async function handle(req: Request, confirmar: boolean) {
  const auth = await requireUser(req);
  if (!auth.ok) return auth.response;
  if (auth.value.role !== "client" || !puedeImportar(mcpConfig(),auth.value.id)) return send({error:"No disponible."},404);
  const id = new URL(req.url).searchParams.get("id");
  if (!isUuid(id)) return send({error:"No disponible."},404);
  const {data,error} = await createServiceClient().rpc("mcp_importacion_usuario",{p_user_id:auth.value.id,p_id:id,p_confirmar:confirmar});
  if (error) return send({error:"No se pudo completar la importación."},503);
  return data ? send(data) : send({error:"Importación caducada o no disponible."},404);
}
export const GET = (req:Request) => handle(req,false);
export const POST = (req:Request) => handle(req,true);
