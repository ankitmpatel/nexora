/**
 * Prints a one-time password reset link, for when you're locked out and email isn't set up.
 *
 *   npm run auth:reset-link -- you@example.com
 *   npm run auth:reset-link            (lists accounts)
 *
 * Uses the same database as the app (DATA_DIR, default ./data).
 */
import { countUsers, findUserByEmail, listUsers } from "@/lib/auth/users";
import { createResetLink, RESET_MINUTES } from "@/lib/auth/reset";

const email = process.argv[2];

if (countUsers() === 0) {
  console.log("No accounts yet. Start the app and open /setup to create the admin account.");
} else if (!email) {
  console.log("Usage: npm run auth:reset-link -- <email>\n\nAccounts:");
  for (const u of listUsers()) console.log(`  ${u.email}  (${u.role}${u.name ? `, ${u.name}` : ""})`);
} else {
  const user = findUserByEmail(email);
  if (!user) {
    console.error(`No account with the email ${email}. Run without arguments to list accounts.`);
    process.exitCode = 1;
  } else {
    const { link } = createResetLink(user.id);
    console.log(`Reset link for ${user.email} (works once, expires in ${RESET_MINUTES} minutes):\n\n  ${link}\n`);
  }
}
