import type { Metadata } from "next";
import Link from "next/link";
import { getAuthConfig } from "@/lib/auth/config";
import { inspectResetToken } from "@/lib/auth/reset";
import { AuthShell } from "@/components/auth/AuthShell";
import { ResetForm } from "@/components/auth/forms";

export const dynamic = "force-dynamic";
// The token is in the URL: don't leak it to other sites through the Referer header.
export const metadata: Metadata = { title: "Choose a new password · AgentFlow", referrer: "no-referrer" };

export default async function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  const { token } = await searchParams;
  const t = typeof token === "string" ? token : "";
  const info = t ? inspectResetToken(t) : null;
  const back = (
    <Link href="/login" className="text-accent hover:underline">
      Back to sign in
    </Link>
  );
  if (!info)
    return (
      <AuthShell title="This link doesn't work" footer={back}>
        <p className="text-sm text-muted">The reset link is invalid, has already been used, or has expired (links last 60 minutes).</p>
        <Link href="/forgot-password" className="mt-4 inline-flex h-8 w-full items-center justify-center rounded-md bg-accent text-sm font-medium text-accent-fg hover:opacity-90">
          Get a new link
        </Link>
      </AuthShell>
    );
  return (
    <AuthShell title="Choose a new password" footer={back}>
      <ResetForm token={t} email={info.email} minLength={getAuthConfig().passwordMinLength} />
    </AuthShell>
  );
}
