import { z } from "zod";
import { publicRoute, readJson } from "@/lib/api";
import { LIMITS } from "@/lib/auth/rateLimit";
import { requestPasswordReset } from "@/lib/auth/reset";
import { rateLimit } from "@/lib/auth/respond";

const Body = z.object({ email: z.email("Enter a valid email").max(254) });

/** Sends a reset link if the email has an account. The answer is the same either way. */
export const POST = publicRoute(async (req: Request) => {
  rateLimit(req, "forgot", LIMITS.forgot);
  const { email } = Body.parse(await readJson(req));
  const { delivered } = await requestPasswordReset(email);
  return { ok: true, emailConfigured: delivered };
});
