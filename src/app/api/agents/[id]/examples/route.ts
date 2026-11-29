import { z } from "zod";
import type { NextRequest } from "next/server";
import { readJson, route } from "@/lib/api";
import { getAgent } from "@/lib/repo";
import { createSupportTour } from "@/lib/examples/supportTour";

const Body = z.object({ example: z.enum(["support-tour"]) });

/** Add a ready-made example (workflows + knowledge base) to an agent. */
export const POST = route(async (req: NextRequest, ctx: RouteContext<"/api/agents/[id]/examples">) => {
  const { id } = await ctx.params;
  getAgent(id);
  Body.parse(await readJson(req));
  return createSupportTour(id);
});
