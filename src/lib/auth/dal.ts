import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE } from "./constants";
import { validateSessionToken } from "./session";
import { toPublicUser } from "./users";

/**
 * Auth checks for Server Components. The proxy only checks that a cookie exists; these check the
 * session against the database. Call them in pages (not just layouts, which don't re-render on
 * client navigation).
 */

export const getCurrentSession = cache(async () => validateSessionToken((await cookies()).get(SESSION_COOKIE)?.value));

export const getCurrentUser = cache(async () => {
  const s = await getCurrentSession();
  return s ? toPublicUser(s.user) : null;
});

export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}
