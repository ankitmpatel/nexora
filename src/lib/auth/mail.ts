import { createTransport } from "nodemailer";
import { getAuthConfig } from "./config";

export interface MailResult {
  /** False when SMTP isn't configured: the message was written to the server log instead. */
  delivered: boolean;
}

export async function sendMail(msg: { to: string; subject: string; text: string; html?: string }): Promise<MailResult> {
  const smtp = getAuthConfig().smtp;
  if (!smtp) {
    console.info(`\n[auth] Email is not configured (Settings → Security → Email). Message for ${msg.to}:\n  Subject: ${msg.subject}\n\n${msg.text.replace(/^/gm, "  ")}\n`);
    return { delivered: false };
  }
  const transport = createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
  });
  try {
    await transport.sendMail({ from: smtp.from || smtp.user, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html });
  } finally {
    transport.close();
  }
  return { delivered: true };
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function passwordResetEmail(name: string, link: string, minutes: number) {
  const hi = name ? `Hi ${name},` : "Hi,";
  const text = `${hi}\n\nSomeone asked to reset the password for your AgentFlow account. Open this link to choose a new one:\n\n${link}\n\nThe link works once and expires in ${minutes} minutes. If you didn't ask for this, you can ignore this email; your password won't change.`;
  const html = `<div style="font:15px/1.5 system-ui,sans-serif;max-width:480px">
<p>${escape(hi)}</p>
<p>Someone asked to reset the password for your AgentFlow account. Click the button to choose a new one.</p>
<p><a href="${escape(link)}" style="display:inline-block;background:#4f46e5;color:#fff;padding:8px 16px;border-radius:6px;text-decoration:none">Reset password</a></p>
<p style="color:#6b6b76;font-size:13px">Or paste this link into your browser: ${escape(link)}<br>It works once and expires in ${minutes} minutes. If you didn't ask for this, ignore this email; your password won't change.</p>
</div>`;
  return { subject: "Reset your AgentFlow password", text, html };
}
