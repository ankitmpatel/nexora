import type { NextRequest } from "next/server";
import { HttpError, readJson, requireAdmin, route } from "@/lib/api";
import { refreshSchedules } from "@/lib/scheduler";
import { EmailAccountError, deleteEmailAccount, emailAccountInput, updateEmailAccount } from "@/lib/emailAccounts";

const wrap = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof EmailAccountError) throw new HttpError(e.status, e.message);
    throw e;
  }
};

/** Body: the account; an empty password keeps the stored one. */
export const PUT = route(async (req: NextRequest, ctx: RouteContext<"/api/email-accounts/[id]">) => {
  requireAdmin(req);
  const { id } = await ctx.params;
  const input = emailAccountInput.parse(await readJson(req));
  return { account: wrap(() => updateEmailAccount(id, input)) };
});

export const DELETE = route(async (req: NextRequest, ctx: RouteContext<"/api/email-accounts/[id]">) => {
  requireAdmin(req);
  const { id } = await ctx.params;
  wrap(() => deleteEmailAccount(id));
  refreshSchedules();
  return { ok: true };
});
