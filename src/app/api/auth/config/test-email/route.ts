import { HttpError, requireAdmin, route } from "@/lib/api";
import { getAuthConfig } from "@/lib/auth/config";
import { sendMail } from "@/lib/auth/mail";

/** Sends a test message to the signed-in admin with the saved SMTP settings. */
export const POST = route(async (req: Request) => {
  const { user } = requireAdmin(req);
  if (!getAuthConfig().smtp) throw new HttpError(400, "Set an SMTP host first.");
  try {
    await sendMail({
      to: user.email,
      subject: "AgentFlow test email",
      text: "Email is set up. Password reset links will be delivered to your users.",
    });
  } catch (e) {
    throw new HttpError(502, `Sending failed: ${(e as Error).message}`);
  }
  return { ok: true, to: user.email };
});
