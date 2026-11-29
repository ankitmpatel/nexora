import { z } from "zod";
import { MCP_NAME_RE } from "@/lib/mcp";

const strMap = z.record(z.string().min(1).max(200), z.string().max(8000));

export const McpServerInput = z
  .object({
    name: z.string().regex(MCP_NAME_RE, "Use 1-32 letters, digits, - or _ (it prefixes tool names)"),
    transport: z.enum(["stdio", "http"]),
    command: z.string().max(1000).default(""),
    args: z.array(z.string().max(4000)).max(100).default([]),
    env: strMap.default({}),
    cwd: z.string().max(1000).default(""),
    url: z.string().max(2000).default(""),
    headers: strMap.default({}),
    auth: z.enum(["none", "oauth"]).default("none"),
    oauth: z
      .object({
        clientId: z.string().max(500).default(""),
        /** Omitted or the mask = keep the stored secret; "" = remove it. */
        clientSecret: z.string().max(2000).optional(),
        scopes: z.string().max(4000).default(""),
        authorizationUrl: z.union([z.literal(""), z.url()]).default(""),
        tokenUrl: z.union([z.literal(""), z.url()]).default(""),
      })
      .optional(),
    enabled: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.transport === "stdio" && !v.command.trim()) ctx.addIssue({ code: "custom", path: ["command"], message: "Command is required" });
    if (v.transport === "http" && !/^https?:\/\//.test(v.url)) ctx.addIssue({ code: "custom", path: ["url"], message: "URL must start with http:// or https://" });
    if (v.auth === "oauth" && v.transport !== "http") ctx.addIssue({ code: "custom", path: ["auth"], message: "OAuth is only available for HTTP servers" });
  });

export type McpServerInputT = z.infer<typeof McpServerInput>;
