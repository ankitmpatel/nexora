import { eq, like } from "drizzle-orm";
import { db, schema } from "@/db/client";

/**
 * Authentication configuration. Stored in the `settings` table under `auth.*` keys, which are kept
 * out of the general /api/settings whitelist so only admins can change them (via /api/auth/config).
 * Environment variables are fallbacks, like the provider keys in src/lib/settings.ts.
 */

export const AUTH_CONFIG_KEYS = [
  "app_url",
  "session_days",
  "password_min_length",
  "smtp_host",
  "smtp_port",
  "smtp_secure",
  "smtp_user",
  "smtp_password",
  "smtp_from",
] as const;
export type AuthConfigKey = (typeof AUTH_CONFIG_KEYS)[number];

const SECRET: AuthConfigKey[] = ["smtp_password"];

const ENV: Record<AuthConfigKey, string> = {
  app_url: "APP_URL",
  session_days: "AUTH_SESSION_DAYS",
  password_min_length: "AUTH_PASSWORD_MIN_LENGTH",
  smtp_host: "SMTP_HOST",
  smtp_port: "SMTP_PORT",
  smtp_secure: "SMTP_SECURE",
  smtp_user: "SMTP_USER",
  smtp_password: "SMTP_PASSWORD",
  smtp_from: "SMTP_FROM",
};

const DEFAULTS: Partial<Record<AuthConfigKey, string>> = {
  session_days: "30",
  password_min_length: "8",
  smtp_port: "587",
  smtp_secure: "false",
};

const dbKey = (k: AuthConfigKey) => `auth.${k}`;

function stored(): Partial<Record<AuthConfigKey, string>> {
  const rows = db.select().from(schema.settings).where(like(schema.settings.key, "auth.%")).all();
  return Object.fromEntries(rows.map((r) => [r.key.slice(5), r.value]));
}

function raw(key: AuthConfigKey, s = stored()): { value: string; source: "db" | "env" | "default" } {
  if (s[key]) return { value: s[key]!, source: "db" };
  const env = process.env[ENV[key]];
  if (env) return { value: env, source: "env" };
  return { value: DEFAULTS[key] ?? "", source: "default" };
}

const clampInt = (v: string, min: number, max: number, fallback: number) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export interface AuthConfig {
  appUrl: string;
  sessionDays: number;
  passwordMinLength: number;
  smtp: { host: string; port: number; secure: boolean; user: string; password: string; from: string } | null;
}

export function getAuthConfig(): AuthConfig {
  const s = stored();
  const v = (k: AuthConfigKey) => raw(k, s).value;
  const host = v("smtp_host");
  return {
    appUrl: v("app_url").replace(/\/+$/, ""),
    sessionDays: clampInt(v("session_days"), 1, 365, 30),
    passwordMinLength: clampInt(v("password_min_length"), 8, 128, 8),
    smtp: host
      ? {
          host,
          port: clampInt(v("smtp_port"), 1, 65535, 587),
          secure: v("smtp_secure") === "true",
          user: v("smtp_user"),
          password: v("smtp_password"),
          from: v("smtp_from") || v("smtp_user"),
        }
      : null,
  };
}

/** Config safe to send to an admin's browser: the SMTP password is never returned. */
export function getPublicAuthConfig() {
  const s = stored();
  const out = {} as Record<AuthConfigKey, { value: string; isSet: boolean; fromEnv: boolean }>;
  for (const key of AUTH_CONFIG_KEYS) {
    const { value, source } = raw(key, s);
    out[key] = { value: SECRET.includes(key) ? "" : value, isSet: Boolean(value), fromEnv: source === "env" };
  }
  return out;
}

/** "" deletes the stored value (falling back to env/default); undefined leaves it alone. */
export function setAuthConfig(values: Partial<Record<AuthConfigKey, string>>) {
  for (const [key, value] of Object.entries(values)) {
    if (!AUTH_CONFIG_KEYS.includes(key as AuthConfigKey) || value === undefined) continue;
    const k = dbKey(key as AuthConfigKey);
    if (value === "") db.delete(schema.settings).where(eq(schema.settings.key, k)).run();
    else
      db.insert(schema.settings)
        .values({ key: k, value })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
        .run();
  }
}

/**
 * Base URL for links in emails. Uses the configured app URL; without one, falls back to
 * localhost rather than the request's Host header, which an attacker could forge to point
 * reset links at their own site.
 */
export function appBaseUrl(): string {
  return getAuthConfig().appUrl || `http://localhost:${process.env.PORT || 3000}`;
}
