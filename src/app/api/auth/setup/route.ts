import { z } from "zod";
import { HttpError, publicRoute, readJson } from "@/lib/api";
import { getAuthConfig } from "@/lib/auth/config";
import { checkPasswordPolicy } from "@/lib/auth/password";
import { signedIn } from "@/lib/auth/respond";
import { countUsers, createUser } from "@/lib/auth/users";

const Body = z.object({
  name: z.string().trim().min(1, "Enter your name").max(100),
  email: z.email("Enter a valid email").max(254),
  password: z.string(),
});

/** First-run setup: creates the first account (an admin). Refused once any account exists. */
export const POST = publicRoute(async (req: Request) => {
  if (countUsers() > 0) throw new HttpError(409, "Setup is already complete. Sign in instead.");
  const body = Body.parse(await readJson(req));
  const problem = checkPasswordPolicy(body.password, getAuthConfig().passwordMinLength);
  if (problem) throw new HttpError(400, problem);
  const user = await createUser({ ...body, role: "admin" }, { onlyIfNone: true });
  return signedIn(req, user);
});
