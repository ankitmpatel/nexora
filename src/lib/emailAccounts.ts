import { asc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db, schema } from "@/db/client";
import type { EmailAccount } from "@/db/schema";

/** An email account as the browser sees it: never the password. */
export type PublicEmailAccount = Omit<EmailAccount, "password"> & { hasPassword: boolean };

const toPublic = ({ password, ...a }: EmailAccount): PublicEmailAccount => ({ ...a, hasPassword: !!password });

export const emailAccountInput = z.object({
  name: z.string().trim().min(1, "Give it a name").max(80),
  host: z
    .string()
    .trim()
    .min(1, "Add the IMAP host")
    .max(253)
    .regex(/^[A-Za-z0-9.-]+$/, "The host is a name like imap.example.com"),
  port: z.coerce.number().int().min(1).max(65535).default(993),
  secure: z.boolean().default(true),
  user: z.string().trim().min(1, "Add the user name").max(320),
  /** Empty on update = keep the stored password. */
  password: z.string().max(1000).optional(),
});
export type EmailAccountInput = z.infer<typeof emailAccountInput>;

export class EmailAccountError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export function listEmailAccounts(): PublicEmailAccount[] {
  return db.select().from(schema.emailAccounts).orderBy(asc(schema.emailAccounts.name)).all().map(toPublic);
}

export function getEmailAccount(id: string): EmailAccount | undefined {
  return db.select().from(schema.emailAccounts).where(eq(schema.emailAccounts.id, id)).get();
}

function nameTaken(name: string, exceptId?: string) {
  const other = db.select({ id: schema.emailAccounts.id }).from(schema.emailAccounts).where(eq(schema.emailAccounts.name, name)).get();
  return !!other && other.id !== exceptId;
}

export function createEmailAccount(input: EmailAccountInput): PublicEmailAccount {
  if (!input.password) throw new EmailAccountError("Add the password (an app password, for most providers).");
  if (nameTaken(input.name)) throw new EmailAccountError(`There is already an account named "${input.name}".`, 409);
  const row = { id: nanoid(), ...input, password: input.password };
  db.insert(schema.emailAccounts).values(row).run();
  return toPublic(getEmailAccount(row.id)!);
}

export function updateEmailAccount(id: string, input: EmailAccountInput): PublicEmailAccount {
  const current = getEmailAccount(id);
  if (!current) throw new EmailAccountError("Email account not found", 404);
  if (nameTaken(input.name, id)) throw new EmailAccountError(`There is already an account named "${input.name}".`, 409);
  const { password, ...rest } = input;
  db.update(schema.emailAccounts)
    .set({ ...rest, ...(password ? { password } : {}), updatedAt: Date.now() })
    .where(eq(schema.emailAccounts.id, id))
    .run();
  return toPublic(getEmailAccount(id)!);
}

/** Workflows whose Email received trigger reads this account. */
export function workflowsUsingAccount(id: string): { id: string; name: string }[] {
  return db
    .select({ id: schema.workflows.id, name: schema.workflows.name, graph: schema.workflows.graph })
    .from(schema.workflows)
    .all()
    .filter((w) => w.graph.nodes.some((n) => n.type === "trigger" && n.data?.config?.mode === "email" && n.data.config.emailAccountId === id))
    .map(({ id, name }) => ({ id, name }));
}

export function deleteEmailAccount(id: string) {
  const used = workflowsUsingAccount(id);
  if (used.length) throw new EmailAccountError(`Used by ${used.map((w) => `"${w.name}"`).join(", ")}. Pick another account in their triggers first.`, 409);
  const r = db.delete(schema.emailAccounts).where(eq(schema.emailAccounts.id, id)).run();
  if (r.changes !== 1) throw new EmailAccountError("Email account not found", 404);
}

/**
 * The account a trigger reads: the one it names, or (when it names none) the only account there is.
 * Throws a message meant for the run log.
 */
export function accountForTrigger(id: unknown): EmailAccount {
  if (typeof id === "string" && id) {
    const a = getEmailAccount(id);
    if (!a) throw new Error("The trigger's email account was deleted. Pick another one in the trigger.");
    return a;
  }
  const all = db.select().from(schema.emailAccounts).limit(2).all();
  if (all.length === 1) return all[0];
  if (!all.length) throw new Error("Email is not set up. Add an email account in Settings → Integrations.");
  throw new Error("Pick which email account the trigger reads.");
}

/** Log in and open the folder, to check the details. Returns how many messages it holds. */
export async function testEmailAccount(a: Pick<EmailAccount, "host" | "port" | "secure" | "user" | "password">, folder = "INBOX"): Promise<{ messages: number; unseen: number }> {
  // Only admins manage accounts, and a mail server on the local network is a fair setup: no private-address guard here.
  const { ImapFlow } = await import("imapflow");
  const client = new ImapFlow({ host: a.host, port: a.port, secure: a.secure, auth: { user: a.user, pass: a.password }, logger: false, connectionTimeout: 15_000, greetingTimeout: 10_000 });
  try {
    await client.connect();
    const status = await client.status(folder, { messages: true, unseen: true });
    if (!status) throw new EmailAccountError(`Logged in, but there is no folder "${folder}".`);
    return { messages: status.messages ?? 0, unseen: status.unseen ?? 0 };
  } catch (e) {
    const err = e as Error & { authenticationFailed?: boolean; responseText?: string };
    if (err.authenticationFailed) throw new EmailAccountError("The server refused the user name or password. Many providers need an app password for IMAP.");
    throw new EmailAccountError(err.responseText || err.message || "Could not connect");
  } finally {
    await client.logout().catch(() => {});
  }
}
