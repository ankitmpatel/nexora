import type { NextRequest } from "next/server";
import { notFound, route } from "@/lib/api";
import { getMcpServer, loadServerTools, publicServer } from "@/lib/mcp";

/** Connect and list tools. Always 200: the result (tools or lastError) is stored on the server row. */
export const POST = route(async (_req: NextRequest, ctx: RouteContext<"/api/mcp/[id]/test">) => {
  const s = getMcpServer((await ctx.params).id);
  if (!s) throw notFound("MCP server not found");
  let ok = true;
  try {
    await loadServerTools(s);
  } catch {
    ok = false;
  }
  return { ok, server: publicServer(getMcpServer(s.id)!) };
});
