/** The Nexora "N" ribbon mark. Same drawing as src/app/icon.svg (the favicon). */
export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} fill="none" aria-hidden className={className}>
      <defs>
        <linearGradient id="nx-l" x1="0" y1="9" x2="0" y2="41" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#3B0FC4" />
          <stop offset="1" stopColor="#A833F5" />
        </linearGradient>
        <linearGradient id="nx-r" x1="0" y1="5" x2="0" y2="37" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#06E6F7" />
          <stop offset="1" stopColor="#0A2FB8" />
        </linearGradient>
        <linearGradient id="nx-d" x1="8" y1="12" x2="40" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#8B2CF5" />
          <stop offset=".55" stopColor="#2563EB" />
          <stop offset="1" stopColor="#06E6F7" />
        </linearGradient>
      </defs>
      <rect x="5" y="9" width="11" height="32" rx="5.5" fill="url(#nx-l)" />
      <rect x="32" y="5" width="11" height="32" rx="5.5" fill="url(#nx-r)" />
      <path d="M10.5 14.5 37.5 31.5" stroke="url(#nx-d)" strokeWidth="11" strokeLinecap="round" />
    </svg>
  );
}

/** Mark + "Nexora" wordmark, with the x picked out in the brand gradient as in the logo. */
export function Logo({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ""}`} aria-label="Nexora">
      <LogoMark size={size} />
      <span className="font-bold tracking-tight text-fg" style={{ fontSize: size * 0.8 }} aria-hidden>
        Ne<span className="text-brand-gradient">x</span>ora
      </span>
    </span>
  );
}
