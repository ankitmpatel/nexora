import type { NextRequest } from "next/server";
import { HttpError, readJson, requireAdmin, route } from "@/lib/api";
import { EmailAccountError, createEmailAccount, emailAccountInput, listEmailAccounts } from "@/lib/emailAccounts";

/** Email accounts (IMAP) for the Email received trigger. Admins only; passwords are never returned. */
export const GET = route(async (req: NextRequest) => {
  requireAdmin(req);
  return { accounts: listEmailAccounts() };
});

export const POST = route(async (req: NextRequest) => {
  requireAdmin(req);
  try {
    return { account: createEmailAccount(emailAccountInput.parse(await readJson(req))) };
  } catch (e) {
    if (e instanceof EmailAccountError) throw new HttpError(e.status, e.message);
    throw e;
  }
});
