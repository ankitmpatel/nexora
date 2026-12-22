import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAuthConfig } from "@/lib/auth/config";
import { countUsers } from "@/lib/auth/users";
import { AuthShell } from "@/components/auth/AuthShell";
import { SetupForm } from "@/components/auth/forms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Set up" };

export default function SetupPage() {
  if (countUsers() > 0) redirect("/login");
  return (
    <AuthShell title="Welcome to Nexora" description="Create the admin account. You can add more people later in Settings → Users & sign-in.">
      <SetupForm minLength={getAuthConfig().passwordMinLength} />
    </AuthShell>
  );
}
