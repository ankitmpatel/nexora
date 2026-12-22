import { db, schema } from "@/db/client";
import { sendMail } from "@/lib/auth/mail";

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

/** Split "a@x.com, b@y.com; c@z.com" into addresses. Throws on anything that isn't one. */
export function parseRecipients(v: unknown): string[] {
  const list = String(v ?? "")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.length) throw new Error("Add at least one recipient.");
  const bad = list.filter((a) => !EMAIL_RE.test(a));
  if (bad.length) throw new Error(`Not an email address: ${bad.join(", ")}`);
  if (list.length > 50) throw new Error("At most 50 recipients.");
  return [...new Set(list)];
}

/**
 * Who an agent may email. `allowlist` is comma-separated addresses or `@domain` entries;
 * when it is empty, only the app's own users can receive mail.
 */
export function recipientAllowed(address: string, allowlist: string): boolean {
  const addr = address.toLowerCase();
  const rules = allowlist
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  if (!rules.length) {
    return db.select({ email: schema.users.email }).from(schema.users).all().some((u) => u.email.toLowerCase() === addr);
  }
  return rules.some((r) => (r.startsWith("@") ? addr.endsWith(r) : addr === r));
}

const htmlToText = (html: string) =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Send a workflow email. Fails when SMTP isn't configured, so a missing setup shows up in the run. */
export async function sendWorkflowEmail(msg: { to: string[]; subject: string; body: string; html?: boolean }) {
  const subject = msg.subject.replace(/[\r\n]+/g, " ").trim();
  if (!subject) throw new Error("The subject is empty.");
  const res = await sendMail({
    to: msg.to.join(", "),
    subject,
    text: msg.html ? htmlToText(msg.body) : msg.body,
    html: msg.html ? msg.body : undefined,
  });
  if (!res.delivered) throw new Error("Email is not set up. Add SMTP settings in Settings → Users & sign-in → Email (SMTP) (the message was written to the server log).");
  return { to: msg.to, subject, delivered: true };
}
