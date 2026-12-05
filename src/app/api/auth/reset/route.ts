import { z } from "zod";
import { HttpError, publicRoute, readJson } from "@/lib/api";
import { LIMITS } from "@/lib/auth/rateLimit";
import { completePasswordReset, inspectResetToken } from "@/lib/auth/reset";
import { rateLimit, signedIn } from "@/lib/auth/respond";

/** Is this reset token still usable? Returns the account's email so the form can show it. */
export const GET = publicRoute(async (req: Request) => {
  rateLimit(req, "reset", LIMITS.reset);
  const info = inspectResetToken(new URL(req.url).searchParams.get("token") ?? "");
  if (!info) throw new HttpError(400, "This reset link is invalid or has expired. Ask for a new one.");
  return info;
});

const Body = z.object({ token: z.string().min(1).max(200), password: z.string() });

/** Sets the new password, signs out every other session, and signs this browser in. */
export const POST = publicRoute(async (req: Request) => {
  rateLimit(req, "reset", LIMITS.reset);
  const { token, password } = Body.parse(await readJson(req));
  const user = await completePasswordReset(token, password);
  return signedIn(req, user);
});
