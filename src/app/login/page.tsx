import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/dal";
import { safeNext } from "@/lib/auth/constants";
import { countUsers } from "@/lib/auth/users";
import { AuthShell } from "@/components/auth/AuthShell";
import { LoginForm } from "@/components/auth/forms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in · AgentFlow" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next } = await searchParams;
  const target = safeNext(typeof next === "string" ? next : undefined);
  if (await getCurrentUser()) redirect(target);
  if (countUsers() === 0) redirect("/setup");
  return (
    <AuthShell title="Sign in to AgentFlow">
      <LoginForm next={target} />
    </AuthShell>
  );
}
