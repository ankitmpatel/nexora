import { z } from "zod";
import { nanoid } from "nanoid";
import { db, schema } from "@/db/client";
import { HttpError, readJson, requireAdmin, route } from "@/lib/api";
import { listMcpServers, mergeOAuth, parseMcpJson } from "@/lib/mcp";
import { McpServerInput } from "../schema";

/** Import servers from a Claude Desktop / Cursor style `mcpServers` JSON. Existing names are skipped. */
export const POST = route(async (req: Request) => {
  requireAdmin(req);
  const { json } = z.object({ json: z.string().min(2).max(100_000) }).parse(await readJson(req));
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new HttpError(400, "Not valid JSON");
  }
  let entries;
  try {
    entries = parseMcpJson(parsed);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  const existing = new Set(listMcpServers().map((s) => s.name));
  const created: string[] = [];
  const skipped: string[] = [];
  for (const entry of entries) {
    if (existing.has(entry.name)) {
      skipped.push(entry.name);
      continue;
    }
    const r = McpServerInput.safeParse(entry);
    if (!r.success) throw new HttpError(400, `Server "${entry.name}": ${r.error.issues.map((i) => i.message).join("; ")}`);
    const { oauth, ...rest } = r.data;
    db.insert(schema.mcpServers).values({ id: nanoid(), ...rest, oauth: rest.auth === "oauth" ? mergeOAuth(oauth, null, false) : null }).run();
    created.push(entry.name);
  }
  return { created, skipped };
});
