import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { getRun } from "@/lib/repo";
import { listAudit, verifyAudit } from "@/engine/audit";

/**
 * The run's audit log and whether its hash chain verifies. `?download=1` returns it as a JSON file,
 * with the run record and the workflow graph that ran, so it can be checked elsewhere.
 */
export const GET = route(async (req: NextRequest, ctx: RouteContext<"/api/runs/[id]/audit">) => {
  const { id } = await ctx.params;
  const { run } = getRun(id);
  const events = listAudit(id);
  const verification = verifyAudit(id);
  if (new URL(req.url).searchParams.get("download") !== "1") return { audited: run.audited, verification, events };
  const body = {
    format: "nexora-run-audit/1",
    exportedAt: new Date().toISOString(),
    hashing: 'hash = sha256(prevHash + "\\n" + canonicalJson({seq, at, type, stepId, nodeId, data})); the first prevHash is sha256("run:" + runId); canonicalJson sorts object keys',
    run: { ...run, output: run.output ?? null },
    verification,
    events,
  };
  return new Response(JSON.stringify(body, null, 2), {
    headers: { "content-type": "application/json", "content-disposition": `attachment; filename="run-${id}-audit.json"` },
  });
});
