import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { HttpError, notFound, readJson, requireAdmin, route } from "@/lib/api";
import { closeMcpServer, getMcpServer, listMcpServers, mergeOAuth, mergeSecrets, publicServer } from "@/lib/mcp";
import { McpServerInput } from "../schema";

type Ctx = RouteContext<"/api/mcp/[id]">;

const load = async (ctx: Ctx) => {
  const s = getMcpServer((await ctx.params).id);
  if (!s) throw notFound("MCP server not found");
  return s;
};

export const GET = route(async (_req: NextRequest, ctx: Ctx) => publicServer(await load(ctx)));

export const PUT = route(async (req: NextRequest, ctx: Ctx) => {
  requireAdmin(req);
  const prev = await load(ctx);
  const body = McpServerInput.parse(await readJson(req));
  if (listMcpServers().some((s) => s.name === body.name && s.id !== prev.id)) throw new HttpError(409, `An MCP server named "${body.name}" already exists`);
  const { oauth, ...rest } = body;
  db.update(schema.mcpServers)
    .set({
      ...rest,
      env: mergeSecrets(body.env, prev.env),
      headers: mergeSecrets(body.headers, prev.headers),
      oauth: rest.auth === "oauth" ? mergeOAuth(oauth, prev.oauth, prev.url !== rest.url || prev.auth !== "oauth") : null,
      updatedAt: Date.now(),
    })
    .where(eq(schema.mcpServers.id, prev.id))
    .run();
  await closeMcpServer(prev.id); // reconnect with the new config on next use
  return publicServer(getMcpServer(prev.id)!);
});

export const DELETE = route(async (req: NextRequest, ctx: Ctx) => {
  requireAdmin(req);
  const s = await load(ctx);
  await closeMcpServer(s.id);
  db.delete(schema.mcpServers).where(eq(schema.mcpServers.id, s.id)).run();
  return { ok: true };
});
