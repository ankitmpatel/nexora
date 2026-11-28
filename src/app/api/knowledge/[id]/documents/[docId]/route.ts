import type { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { route } from "@/lib/api";

export const DELETE = route(async (_req: NextRequest, ctx: RouteContext<"/api/knowledge/[id]/documents/[docId]">) => {
  const { id, docId } = await ctx.params;
  db.delete(schema.kbDocuments).where(and(eq(schema.kbDocuments.id, docId), eq(schema.kbDocuments.kbId, id))).run();
  return { ok: true };
});
