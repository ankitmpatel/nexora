"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { CheckCircle2, Eye, EyeOff } from "lucide-react";
import { Button, Input, Label, api } from "@/components/ui";

function useSubmit(fn: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return { busy, error, setError, onSubmit };
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <Label hint={hint}>{label}</Label>
      {children}
    </label>
  );
}

export function PasswordInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input {...props} type={show ? "text" : "password"} className="pr-8" />
      <button
        type="button"
        onClick={() => setShow(!show)}
        className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-muted hover:text-fg"
        aria-label={show ? "Hide password" : "Show password"}
        tabIndex={-1}
      >
        {show ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
    </div>
  );
}

const ErrorText = ({ children }: { children: ReactNode }) =>
  children ? (
    <p role="alert" className="rounded-md bg-danger/10 px-2.5 py-1.5 text-sm text-danger">
      {children}
    </p>
  ) : null;

/** Full page load after signing in, so the layout (nav rail) renders for the signed-in user. */
const go = (to: string) => {
  window.location.href = to;
};

export function LoginForm({ next }: { next: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, onSubmit } = useSubmit(async () => {
    await api("/api/auth/login", { method: "POST", json: { email, password } });
    go(next);
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3.5">
      <Field label="Email">
        <Input type="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field
        label="Password"
        hint={
          <Link href="/forgot-password" className="text-accent-ink hover:underline">
            Forgot password?
          </Link>
        }
      >
        <PasswordInput autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" variant="primary" className="w-full" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}

export function SetupForm({ minLength }: { minLength: number }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const { busy, error, setError, onSubmit } = useSubmit(async () => {
    if (password !== confirm) throw new Error("The passwords don't match.");
    await api("/api/auth/setup", { method: "POST", json: { name, email, password } });
    go("/");
  });
  return (
    <form onSubmit={(e) => (setError(""), onSubmit(e))} className="space-y-3.5">
      <Field label="Your name">
        <Input autoComplete="name" autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Email">
        <Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Password" hint={`At least ${minLength} characters`}>
        <PasswordInput autoComplete="new-password" required minLength={minLength} value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Field label="Confirm password">
        <PasswordInput autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" variant="primary" className="w-full" disabled={busy}>
        {busy ? "Creating account…" : "Create admin account"}
      </Button>
    </form>
  );
}

export function ForgotForm() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<null | { emailConfigured: boolean }>(null);
  const { busy, error, onSubmit } = useSubmit(async () => {
    setSent(await api<{ emailConfigured: boolean }>("/api/auth/forgot", { method: "POST", json: { email } }));
  });
  if (sent)
    return (
      <div className="space-y-3 text-sm">
        <div className="flex items-start gap-2">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" />
          <p>
            If <span className="font-medium">{email}</span> has an account, a link to reset its password is on its way. It expires in 60 minutes.
          </p>
        </div>
        {!sent.emailConfigured && (
          <p className="rounded-md bg-warning/12 px-2.5 py-2 text-muted">
            Email isn&apos;t set up on this server, so the link was written to the server log instead. An admin can also create a reset link in Settings → Users & sign-in, or
            run <code className="font-mono text-xs">npm run auth:reset-link -- {email || "you@example.com"}</code>.
          </p>
        )}
      </div>
    );
  return (
    <form onSubmit={onSubmit} className="space-y-3.5">
      <Field label="Email">
        <Input type="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" variant="primary" className="w-full" disabled={busy}>
        {busy ? "Sending…" : "Send reset link"}
      </Button>
    </form>
  );
}

export function ResetForm({ token, email, minLength }: { token: string; email: string; minLength: number }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const { busy, error, onSubmit } = useSubmit(async () => {
    if (password !== confirm) throw new Error("The passwords don't match.");
    await api("/api/auth/reset", { method: "POST", json: { token, password } });
    go("/");
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3.5">
      {/* Lets password managers save the new password against the right account. */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      <p className="text-sm text-muted">
        Choose a new password for <span className="font-medium text-fg">{email}</span>. You&apos;ll be signed out everywhere else.
      </p>
      <Field label="New password" hint={`At least ${minLength} characters`}>
        <PasswordInput autoComplete="new-password" autoFocus required minLength={minLength} value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Field label="Confirm new password">
        <PasswordInput autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" variant="primary" className="w-full" disabled={busy}>
        {busy ? "Saving…" : "Set new password"}
      </Button>
    </form>
  );
}
