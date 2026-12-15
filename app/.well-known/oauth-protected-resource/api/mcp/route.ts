import { protectedResourceResponse } from "@/lib/mcp/metadataRoute";

export const dynamic = "force-dynamic";
export function GET() {
  return protectedResourceResponse();
}
