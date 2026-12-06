import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { startRun } from "@/engine/run";
import { httpRequest } from "@/engine/tools/http";
import { getSetting } from "@/lib/settings";
import { kvDelete, kvGet, kvSeen, kvSet } from "@/lib/kv";
import { getPath, parseFeed } from "@/lib/feed";

const SEEN_TTL = 90 * 24 * 3600; // forget items after 90 days
const MAX_RUNS_PER_CHECK = 25;

const triggerScope = (workflowId: string) => `trigger:${workflowId}`;

function triggerConfig(workflowId: string) {
  const wf = db.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId)).get();
  if (!wf) throw new Error(`Workflow not found: ${workflowId}`);
  return (wf.graph.nodes.find((n) => n.type === "trigger")?.data?.config ?? {}) as Record<string, unknown>;
}

/** The items of a feed response: RSS/Atom XML, or a JSON array (optionally at `itemsPath`). */
export function feedItems(body: unknown, itemsPath = "", idPath = ""): { id: string; item: unknown }[] {
  if (typeof body === "string") {
    if (!/<(rss|feed|rdf:RDF)\b/i.test(body)) throw new Error("The feed URL didn't return RSS, Atom or JSON.");
    return parseFeed(body).map((item) => ({ id: item.id, item }));
  }
  const list = getPath(body, itemsPath);
  if (!Array.isArray(list)) throw new Error(itemsPath ? `Nothing is a list at "${itemsPath}" in the response.` : "The JSON response isn't a list; set the items path.");
  return list.map((item) => {
    const o = (item ?? {}) as Record<string, unknown>;
    const raw = idPath ? getPath(item, idPath) : (o.id ?? o.guid ?? o.link ?? o.url);
    return { id: raw === undefined || raw === null ? JSON.stringify(item) : String(raw), item };
  });
}

/**
 * Check a poll trigger's feed and start one run per item not seen before (oldest first).
 * The first check for a URL only records what's there, so turning a trigger on doesn't flood runs.
 */
export async function checkFeed(workflowId: string): Promise<{ started: string[]; skipped: number; initialized: boolean }> {
  const cfg = triggerConfig(workflowId);
  const url = String(cfg.pollUrl ?? "").trim();
  if (!url) throw new Error("The trigger has no feed URL.");
  const res = await httpRequest({ method: "GET", url, headers: { accept: "application/rss+xml, application/atom+xml, application/json, text/xml;q=0.9, */*;q=0.5" }, timeoutMs: 20_000 });
  if (!res.ok) throw new Error(`The feed answered HTTP ${res.status}.`);
  const items = feedItems(res.body, String(cfg.itemsPath ?? ""), String(cfg.idPath ?? ""));
  const scope = triggerScope(workflowId);

  // A new (or changed) URL: record everything that's already there and start nothing.
  if (kvGet(scope, "__feed_url")?.value !== url) {
    for (const { id } of items) kvSeen(scope, `item:${id}`, SEEN_TTL);
    kvSet(scope, "__feed_url", url);
    return { started: [], skipped: items.length, initialized: true };
  }

  const started: string[] = [];
  let skipped = 0;
  // Feeds list newest first; run the oldest new item first.
  for (const { id, item } of [...items].reverse()) {
    if (kvSeen(scope, `item:${id}`, SEEN_TTL)) {
      skipped++;
      continue;
    }
    if (started.length >= MAX_RUNS_PER_CHECK) {
      // Over the limit: forget it again so the next check picks it up.
      kvDelete(scope, `item:${id}`);
      continue;
    }
    started.push(startRun({ workflowId, input: { item }, trigger: "poll", sessionId: "poll" }).runId);
  }
  return { started, skipped, initialized: false };
}

export interface ImapAccount {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
}

export function imapAccount(): ImapAccount | undefined {
  const host = getSetting("imap_host");
  const user = getSetting("imap_user");
  const password = getSetting("imap_password");
  if (!host || !user || !password) return undefined;
  return { host, user, password, port: Number(getSetting("imap_port")) || 993, secure: getSetting("imap_secure") !== "false" };
}

/**
 * Check the IMAP folder for unread messages and start one run per message that passes the filters.
 * Started messages are marked read. Filtered-out messages are left unread but not looked at again.
 */
export async function checkEmail(workflowId: string): Promise<{ started: string[]; skipped: number }> {
  const account = imapAccount();
  if (!account) throw new Error("Email is not set up. Add the IMAP account in Settings → Integrations.");
  const cfg = triggerConfig(workflowId);
  const folder = String(cfg.emailFolder || "INBOX");
  const fromFilter = String(cfg.fromFilter ?? "").trim().toLowerCase();
  const subjectFilter = String(cfg.subjectFilter ?? "").trim().toLowerCase();
  const scope = triggerScope(workflowId);

  const { ImapFlow } = await import("imapflow");
  const { simpleParser } = await import("mailparser");
  const client = new ImapFlow({ host: account.host, port: account.port, secure: account.secure, auth: { user: account.user, pass: account.password }, logger: false });
  await client.connect();
  const started: string[] = [];
  let skipped = 0;
  try {
    const lock = await client.getMailboxLock(folder);
    try {
      const validity = String((client.mailbox && typeof client.mailbox === "object" && client.mailbox.uidValidity) || "0");
      const uids = ((await client.search({ seen: false }, { uid: true })) || []).slice(0, MAX_RUNS_PER_CHECK * 2);
      for (const uid of uids) {
        const key = `uid:${validity}:${uid}`;
        if (kvGet(scope, key)) {
          skipped++;
          continue;
        }
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!msg || !msg.source) continue;
        const mail = await simpleParser(msg.source);
        const from = mail.from?.text ?? "";
        const subject = mail.subject ?? "";
        kvSet(scope, key, true, SEEN_TTL);
        if ((fromFilter && !from.toLowerCase().includes(fromFilter)) || (subjectFilter && !subject.toLowerCase().includes(subjectFilter))) {
          skipped++;
          continue;
        }
        const to = Array.isArray(mail.to) ? mail.to.map((t) => t.text).join(", ") : (mail.to?.text ?? "");
        const input = {
          from,
          to,
          subject,
          text: (mail.text ?? "").slice(0, 100_000),
          html: typeof mail.html === "string" ? mail.html.slice(0, 200_000) : "",
          date: mail.date?.toISOString() ?? null,
          messageId: mail.messageId ?? null,
        };
        started.push(startRun({ workflowId, input, trigger: "email", sessionId: "email" }).runId);
        await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
        if (started.length >= MAX_RUNS_PER_CHECK) break;
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return { started, skipped };
}
