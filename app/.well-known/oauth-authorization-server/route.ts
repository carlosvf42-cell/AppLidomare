import { authorizationServerResponse } from "@/lib/mcp/metadataRoute";

export const dynamic = "force-dynamic";
export function GET() {
  return authorizationServerResponse();
}
