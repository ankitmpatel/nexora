import { nanoid } from "nanoid";
import { HttpError, readJson, requireAdmin, route } from "@/lib/api";
import { db, schema } from "@/db/client";
import { getMcpServer, listMcpServers, mergeOAuth, publicServer } from "@/lib/mcp";
import { McpServerInput } from "./schema";

export const GET = route(async () => listMcpServers().map(publicServer));

export const POST = route(async (req: Request) => {
  requireAdmin(req); // stdio servers run commands on this machine
  const body = McpServerInput.parse(await readJson(req));
  if (listMcpServers().some((s) => s.name === body.name)) throw new HttpError(409, `An MCP server named "${body.name}" already exists`);
  const id = nanoid();
  const { oauth, ...rest } = body;
  db.insert(schema.mcpServers).values({ id, ...rest, oauth: rest.auth === "oauth" ? mergeOAuth(oauth, null, false) : null }).run();
  return publicServer(getMcpServer(id)!);
});
