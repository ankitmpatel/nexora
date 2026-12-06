import { parseRecipients, sendWorkflowEmail } from "@/lib/email";
import { fetchPage, webSearch } from "@/lib/web";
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

export const chatMessageNode: NodeExecutor = async (ctx, c) => {
  const url = String(c.webhookUrl ?? "").trim();
  if (!url) throw new Error("Add the incoming webhook URL.");
  const text = stringify(c.text);
  if (!text.trim()) throw new Error("The message is empty.");
  const res = await httpRequest({ method: "POST", url, body: chatPayload(String(c.service ?? "slack"), text), timeoutMs: 15000, signal: ctx.run.signal });
  if (!res.ok) throw new Error(`The webhook answered HTTP ${res.status}: ${stringify(res.body).slice(0, 300)}`);
  return { output: { status: res.status, ok: res.ok, body: res.body } };
};
