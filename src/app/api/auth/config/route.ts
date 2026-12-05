import { z } from "zod";
import { readJson, requireAdmin, route } from "@/lib/api";
import { AUTH_CONFIG_KEYS, getPublicAuthConfig, setAuthConfig } from "@/lib/auth/config";

export const GET = route(async (req: Request) => {
  requireAdmin(req);
  return getPublicAuthConfig();
});

const int = (min: number, max: number) => z.union([z.literal(""), z.string().regex(/^\d+$/, "Must be a whole number").refine((v) => +v >= min && +v <= max, `Must be between ${min} and ${max}`)]);

const Body = z
  .object({
    app_url: z.union([z.literal(""), z.url({ protocol: /^https?$/, error: "Must be an http(s) URL" })]),
    session_days: int(1, 365),
    password_min_length: int(8, 128),
    smtp_host: z.string().trim().max(255),
    smtp_port: int(1, 65535),
    smtp_secure: z.enum(["", "true", "false"]),
    smtp_user: z.string().max(255),
    smtp_password: z.string().max(1000),
    smtp_from: z.string().max(255),
  } satisfies Record<(typeof AUTH_CONFIG_KEYS)[number], z.ZodType>)
  .partial();

export const PUT = route(async (req: Request) => {
  requireAdmin(req);
  setAuthConfig(Body.parse(await readJson(req)));
  return getPublicAuthConfig();
});
