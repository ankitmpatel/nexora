import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db, schema } from "@/db/client";
import { route } from "@/lib/api";
import { listVersions } from "@/lib/repo";
import { diffGraphs, summarizeDiff } from "@/engine/diff";

/** Every kept version, newest first, each with a summary of what changed since the version before it. */
export const GET = route(async (_req: NextRequest, ctx: RouteContext<"/api/workflows/[id]/versions">) => {
  const { id } = await ctx.params;
  const versions = listVersions(id);
  const graphs = new Map(
    db
      .select({ version: schema.workflowVersions.version, graph: schema.workflowVersions.graph })
      .from(schema.workflowVersions)
      .where(eq(schema.workflowVersions.workflowId, id))
      .all()
      .map((r) => [r.version, r.graph]),
  );
  return versions.map((v) => {
    // Versions from before the history started weren't kept, so the oldest kept one has nothing to compare with.
    const prev = graphs.get(v.version - 1);
    return { ...v, changes: prev ? summarizeDiff(diffGraphs(prev, graphs.get(v.version)!)) : null };
  });
});
