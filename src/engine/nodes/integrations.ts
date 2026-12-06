import { parseRecipients, sendWorkflowEmail } from "@/lib/email";
import { fetchPage, webSearch } from "@/lib/web";
import { assertPublicUrl, hostAllowed } from "@/lib/netguard";
import type { NodeExecutor } from "../context";
import { stringify } from "../template";
import { httpRequest } from "../tools/http";

export const sendEmailNode: NodeExecutor = async (_ctx, c) => {
  const to = parseRecipients(stringify(c.to));
  const output = await sendWorkflowEmail({ to, subject: stringify(c.subject), body: stringify(c.body), html: c.format === "html" });
  return { output };
};

const hostList = (v: unknown) =>
  String(v ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

export const webSearchNode: NodeExecutor = async (ctx, c) => {
  const query = stringify(c.query);
  const results = await webSearch(query, Number(c.count) || 5, ctx.run.signal);
  const text = results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`).join("\n\n");
  return { output: { query, results, text } };
};

export const fetchUrlNode: NodeExecutor = async (ctx, c) => {
  const url = stringify(c.url).trim();
  if (!url) throw new Error("The URL is empty. Check that its {{paths}} resolve.");
  return { output: await fetchPage(url, { allowlist: hostList(c.allowedHosts), maxChars: Number(c.maxChars) || 20000, signal: ctx.run.signal }) };
};

/** The JSON body each service's incoming webhook expects. */
export function chatPayload(service: string, text: string): unknown {
  switch (service) {
    case "discord":
      return { content: text.length > 2000 ? `${text.slice(0, 1999)}…` : text };
    case "teams":
      // Teams "Workflows" webhooks (which replaced Office 365 connectors) take an Adaptive Card.
      return {
        type: "message",
        attachments: [
          {
            contentType: "application/vnd.microsoft.card.adaptive",
            content: { $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", body: [{ type: "TextBlock", text, wrap: true }] },
          },
        ],
      };
    default:
      return { text };
  }
}

/** Where each service's incoming webhooks live. "generic" may be any public host. */
const WEBHOOK_HOSTS: Record<string, { label: string; hosts: string[] }> = {
  slack: { label: "Slack", hosts: ["hooks.slack.com"] },
  discord: { label: "Discord", hosts: ["discord.com", "discordapp.com"] },
  // Office 365 connectors, and Teams "Workflows" (Power Automate) webhooks.
  teams: { label: "Teams", hosts: ["webhook.office.com", "outlook.office.com", "logic.azure.com", "api.powerplatform.com"] },
};

/**
 * Check a chat webhook URL before posting to it: a named service's URL must be https on that
 * service's host, and no URL may point into the server's own network (SSRF).
 */
export async function checkWebhookUrl(service: string, raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("The webhook URL is not a valid URL.");
  }
  const known = WEBHOOK_HOSTS[service];
  if (known) {
    if (url.protocol !== "https:") throw new Error(`${known.label} webhook URLs start with https://.`);
    if (!hostAllowed(url.hostname, known.hosts)) {
      throw new Error(`That isn't a ${known.label} webhook URL (expected a host under ${known.hosts.join(", ")}). For any other URL, choose "Other".`);
    }
  }
  return assertPublicUrl(url.toString());
}

export const chatMessageNode: NodeExecutor = async (ctx, c) => {
  const raw = String(c.webhookUrl ?? "").trim();
  if (!raw) throw new Error("Add the incoming webhook URL.");
  const service = String(c.service ?? "slack");
  const url = (await checkWebhookUrl(service, raw)).toString();
  const text = stringify(c.text);
  if (!text.trim()) throw new Error("The message is empty.");
  // Redirects aren't followed: a public URL must not bounce the post into the private network.
  const res = await httpRequest({ method: "POST", url, body: chatPayload(service, text), timeoutMs: 15000, signal: ctx.run.signal, redirect: "manual" });
  if (!res.ok) throw new Error(`The webhook answered HTTP ${res.status}: ${stringify(res.body).slice(0, 300)}`);
  return { output: { status: res.status, ok: res.ok, body: res.body } };
};
