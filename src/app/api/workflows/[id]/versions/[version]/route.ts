import type { NextRequest } from "next/server";
import { HttpError, route } from "@/lib/api";
import { getVersion } from "@/lib/repo";

export const GET = route(async (_req: NextRequest, ctx: RouteContext<"/api/workflows/[id]/versions/[version]">) => {
  const { id, version } = await ctx.params;
  const v = Number(version);
  if (!Number.isInteger(v)) throw new HttpError(400, "Invalid version");
  return getVersion(id, v);
});
