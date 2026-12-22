import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { listAllRuns, parseRunFilters } from "@/lib/runs";

/**
 * Runs across every workflow, newest first. Query: status, trigger, agent, workflow, period (24h | 7d | 30d),
 * q (run id prefix, workflow name or error text), sub=1 (include sub-runs), cursor (nextCursor of the last page), limit.
 * Signed-in users only: API keys see runs through the per-workflow endpoints.
 */
export const GET = route(async (req: NextRequest) => {
  const p = req.nextUrl.searchParams;
  return listAllRuns(parseRunFilters(p), { cursor: p.get("cursor") ?? undefined, limit: Number(p.get("limit")) || undefined });
});
