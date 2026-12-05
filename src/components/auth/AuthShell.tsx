import type { ReactNode } from "react";
import { Logo } from "@/components/Logo";

/** Centered card used by the sign-in, setup and password reset pages. */
export function AuthShell({ title, description, children, footer }: { title: string; description?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="relative flex min-h-full items-center justify-center overflow-hidden bg-bg px-4 py-12">
      {/* Soft brand glow behind the card */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-1/2 h-[520px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-15 blur-3xl dark:opacity-25"
        style={{ background: "radial-gradient(circle at 30% 40%, var(--brand-purple), transparent 60%), radial-gradient(circle at 70% 60%, var(--brand-cyan), transparent 60%)" }}
      />
      <div className="relative w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-4 text-center">
          <div className="flex flex-col items-center gap-1.5">
            <Logo size={34} />
            <p className="text-[11px] font-medium tracking-[0.18em] text-slate uppercase">Orchestrate Intelligence.</p>
          </div>
          <div>
            <h1 className="text-lg font-semibold">{title}</h1>
            {description && <p className="mt-1 text-sm text-muted">{description}</p>}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface/90 p-5 shadow-xl shadow-black/5 backdrop-blur dark:shadow-2xl dark:shadow-black/40">{children}</div>
        {footer && <div className="mt-4 text-center text-sm text-muted">{footer}</div>}
      </div>
    </div>
  );
}
