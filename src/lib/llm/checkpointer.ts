import path from "node:path";
import fs from "node:fs";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { DATA_DIR } from "@/db/client";

const g = globalThis as unknown as { __checkpointer?: SqliteSaver };

/** Shared LangGraph checkpointer: holds conversation memory per thread_id. */
export function getCheckpointer(): SqliteSaver {
  if (!g.__checkpointer) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const saver = SqliteSaver.fromConnString(path.join(DATA_DIR, "checkpoints.db"));
    // Tables are otherwise created lazily on first read/write, but deleteThread() and our direct
    // queries (listThreads) skip that and fail with "no such table" on a fresh database.
    (saver as unknown as { setup: () => void }).setup();
    g.__checkpointer = saver;
  }
  return g.__checkpointer;
}

export function memoryThreadId(agentId: string, sessionId: string, memoryKey: string) {
  return `${agentId}:${sessionId}:${memoryKey}`;
}

type SqliteLike = { prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] } };

/** Thread ids stored by the checkpointer that start with a prefix. */
export function listThreads(prefix: string): string[] {
  const saver = getCheckpointer() as unknown as { db: SqliteLike };
  const like = prefix.replace(/[\\%_]/g, (m) => `\\${m}`) + "%";
  return (saver.db.prepare(`SELECT DISTINCT thread_id FROM checkpoints WHERE thread_id LIKE ? ESCAPE '\\' AND checkpoint_ns = ''`).all(like) as { thread_id: string }[]).map(
    (r) => r.thread_id,
  );
}

export interface MemoryMessage {
  role: string;
  content: string;
}

export async function getThreadMessages(threadId: string): Promise<MemoryMessage[]> {
  const tuple = await getCheckpointer().getTuple({ configurable: { thread_id: threadId } });
  const msgs = (tuple?.checkpoint.channel_values?.messages ?? []) as { getType?: () => string; content: unknown; tool_calls?: unknown[] }[];
  return msgs.map((m) => {
    const role = m.getType?.() ?? "unknown";
    const content =
      typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((b: { type?: string; text?: string }) => (b?.type === "text" ? b.text : "")).join("")
          : JSON.stringify(m.content);
    return { role, content: content || (m.tool_calls?.length ? `[tool calls: ${m.tool_calls.length}]` : "") };
  });
}

/** Session memory = all threads `${agentId}:${sessionKey}:*`. */
export async function clearSessionMemory(agentId: string, sessionKey: string) {
  const threads = listThreads(`${agentId}:${sessionKey}:`);
  for (const t of threads) await getCheckpointer().deleteThread(t);
  return threads.length;
}
