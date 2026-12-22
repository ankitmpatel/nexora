import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";
import type { WorkflowGraph } from "@/engine/types";

const { db, schema } = await import("@/db/client");
const { createUser } = await import("@/lib/auth/users");
const { createSession } = await import("@/lib/auth/session");
const { runWorkflow } = await import("@/engine/run");
const repo = await import("@/lib/repo");
const runRoute = await import("@/app/api/runs/[id]/route");
const retryRoute = await import("@/app/api/runs/[id]/retry/route");
const rerunRoute = await import("@/app/api/runs/[id]/rerun/route");

const BASE = "http://localhost:3000";
let cookie = "";
const req = (path: string, init: { method?: string; json?: unknown } = {}) =>
  new NextRequest(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers: { host: "localhost:3000", origin: BASE, cookie, ...(init.json !== undefined ? { "content-type": "application/json" } : {}) },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const runOf = (id: string) => db.select().from(schema.runs).where(eq(schema.runs.id, id)).get()!;

const graph = (code: string): WorkflowGraph => ({
  nodes: [node("t", "trigger"), node("c", "transform", { code }), node("o", "output", { name: "result", value: "{{prev.v}}" })],
  edges: [edge("t", "c"), edge("c", "o")],
});

beforeAll(async () => {
  const user = await createUser({ email: "ops@example.com", name: "Ops", password: "password123", role: "member" });
  cookie = `af_session=${createSession(user.id).token}`;
});

describe("run routes: retry and re-run", () => {
  it("say whether a run can be retried, and retry it from the editor's graph", async () => {
    const wf = makeWorkflow(makeAgent(), graph("throw new Error('nope')"));
    const failed = await runWorkflow({ workflowId: wf, input: { n: 1 } });

    let res = await runRoute.GET(req(`/api/runs/${failed.runId}`), ctx(failed.runId));
    expect(((await res.json()) as { retry: unknown }).retry).toEqual({ ok: true });

    repo.setDraft(wf, graph("return { v: 'fixed' }"), 0, null);
    res = await retryRoute.POST(req(`/api/runs/${failed.runId}/retry`, { method: "POST", json: { from: "editor" } }), ctx(failed.runId));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ runId: failed.runId });
    await vi.waitFor(() => expect(runOf(failed.runId)).toMatchObject({ status: "succeeded", output: "fixed" }));
    // Finished now, so there's nothing to retry.
    res = await retryRoute.POST(req(`/api/runs/${failed.runId}/retry`, { method: "POST" }), ctx(failed.runId));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/Only failed runs/) });
  });

  it("re-run starts a new run with the same input", async () => {
    const wf = makeWorkflow(makeAgent(), graph("return { v: input.n * 2 }"));
    const first = await runWorkflow({ workflowId: wf, input: { n: 21 } });
    const res = await rerunRoute.POST(req(`/api/runs/${first.runId}/rerun`, { method: "POST" }), ctx(first.runId));
    const { runId } = (await res.json()) as { runId: string };
    expect(runId).not.toBe(first.runId);
    await vi.waitFor(() => expect(runOf(runId)).toMatchObject({ status: "succeeded", output: 42, trigger: "manual", input: { n: 21 } }));
    expect(runOf(runId).actor).toMatchObject({ type: "user", label: "ops@example.com" });
  });
});
