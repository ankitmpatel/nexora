import type { NextRequest } from "next/server";
import { z } from "zod";
import { HttpError, readJson, requireAdmin, route } from "@/lib/api";
import { EmailAccountError, emailAccountInput, getEmailAccount, testEmailAccount } from "@/lib/emailAccounts";

const Body = emailAccountInput.omit({ name: true }).extend({ id: z.string().optional(), folder: z.string().max(200).optional() });

/**
 * Log in to an IMAP account and open a folder. Tests the form's values before they are saved;
 * with `id` and no password, uses the stored password.
 */
export const POST = route(async (req: NextRequest) => {
  requireAdmin(req);
  const body = Body.parse(await readJson(req));
  let password = body.password;
  if (!password && body.id) password = getEmailAccount(body.id)?.password;
  if (!password) throw new HttpError(400, "Add the password.");
  try {
    const r = await testEmailAccount({ host: body.host, port: body.port, secure: body.secure, user: body.user, password }, body.folder || "INBOX");
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof EmailAccountError) return { ok: false, error: e.message };
    throw e;
  }
});
