import type { NextRequest } from "next/server";
import { HttpError, notFound, requireAdmin, route } from "@/lib/api";
import { closeMcpServer, getMcpServer, publicServer } from "@/lib/mcp";
import { disconnect, startAuthorization } from "@/lib/mcpOAuth";

type Ctx = RouteContext<"/api/mcp/[id]/oauth">;

/** Callback URL to register with the OAuth provider; must match how the app is opened (e.g. localhost:3000). */
const redirectUriFor = (req: NextRequest) => `${req.nextUrl.origin}/api/mcp/oauth/callback`;

/** Start sign-in: returns the authorization URL to open in a browser window. */
export const POST = route(async (req: NextRequest, ctx: Ctx) => {
  requireAdmin(req); // the signed-in account is shared by every workflow
  const s = getMcpServer((await ctx.params).id);
  if (!s) throw notFound("MCP server not found");
  if (s.auth !== "oauth") throw new HttpError(400, "OAuth is not enabled for this server");
  return { url: await startAuthorization(s, redirectUriFor(req)), redirectUri: redirectUriFor(req) };
});

/** Sign out: forget the stored tokens. */
export const DELETE = route(async (req: NextRequest, ctx: Ctx) => {
  requireAdmin(req);
  const s = getMcpServer((await ctx.params).id);
  if (!s) throw notFound("MCP server not found");
  disconnect(s);
  await closeMcpServer(s.id);
  return publicServer(getMcpServer(s.id)!);
});
