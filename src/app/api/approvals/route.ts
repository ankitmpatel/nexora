import type { NextRequest } from "next/server";
import { route } from "@/lib/api";
import { listApprovals, pendingCount } from "@/engine/approvals";

/** ?status=pending|approved|rejected|expired|cancelled & ?runId=… ; ?count=1 returns only the pending count. */
export const GET = route(async (req: NextRequest) => {
  const q = req.nextUrl.searchParams;
  if (q.get("count")) return { pending: pendingCount() };
  return { approvals: listApprovals({ status: q.get("status") ?? undefined, runId: q.get("runId") ?? undefined }) };
});
