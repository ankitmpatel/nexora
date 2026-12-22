import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";
import type { WorkflowGraph } from "@/engine/types";

const { db, schema } = await import("@/db/client");
const { createUser } = await import("@/lib/auth/users");
const { createSession } = await import("@/lib/auth/session");
const workflowRoute = await import("@/app/api/workflows/[id]/route");
const publishRoute = await import("@/app/api/workflows/[id]/publish/route");
const draftRoute = await import("@/app/api/workflows/[id]/draft/route");
const versionsRoute = await import("@/app/api/workflows/[id]/versions/route");
const versionRoute = await import("@/app/api/workflows/[id]/versions/[version]/route");
const restoreRoute = await import("@/app/api/workflows/[id]/versions/[version]/restore/route");
const runRoute = await import("@/app/api/workflows/[id]/run/route");

const BASE = "http://localhost:3000";
let cookie = "";

function req(path: string, init: { method?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = { host: "localhost:3000", origin: BASE, cookie };
  if (init.json !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(`${BASE}${path}`, { method: init.method ?? "GET", headers, body: init.json !== undefined ? JSON.stringify(init.json) : undefined });
}

const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) }) as never;

const simple = (value: string): WorkflowGraph => ({
  nodes: [node("t", "trigger"), node("o", "output", { name: "result", value })],
  edges: [edge("t", "o")],
});

interface View {
  graph: WorkflowGraph;
  draft: { version: number; draftRevision: number; hasDraft: boolean; draftUpdatedBy: string | null };
}

beforeAll(async () => {
  const user = await createUser({ email: "editor@example.com", name: "Ed", password: "password123", role: "member" });
  cookie = `af_session=${createSession(user.id).token}`;
});

let id: string;
beforeEach(() => {
  id = makeWorkflow(makeAgent(), simple("v1"));
});

const put = (json: unknown) => workflowRoute.PUT(req(`/api/workflows/${id}`, { method: "PUT", json }), ctx({ id }));

describe("workflow routes: drafts, publishing and versions", () => {
  it("saving goes to the draft and names who saved it; a stale save is refused", async () => {
    let res = await put({ graph: simple("v2"), baseRevision: 0 });
    expect(res.status).toBe(200);
    const view = (await res.json()) as View;
    expect(view.draft).toEqual({ version: 1, draftRevision: 1, hasDraft: true, draftUpdatedBy: "editor@example.com" });
    expect(view.graph).toEqual(simple("v2"));

    res = await put({ graph: simple("v3"), baseRevision: 0 });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/editor@example.com/), details: { code: "stale_draft", draftRevision: 1 } });

    expect((await put({ graph: simple("v3") })).status).toBe(400);
  });

  it("settings save at once without touching the draft or the version", async () => {
    const res = await put({ name: "Renamed", enabled: false });
    expect(((await res.json()) as View).draft).toMatchObject({ version: 1, draftRevision: 0, hasDraft: false });
    expect(db.select().from(schema.workflows).where(eq(schema.workflows.id, id)).get()).toMatchObject({ name: "Renamed", enabled: false, version: 1 });
  });

  it("publish, list, compare, restore and discard", async () => {
    await put({ graph: simple("v2"), baseRevision: 0 });
    let res = await publishRoute.POST(req(`/api/workflows/${id}/publish`, { method: "POST", json: { baseRevision: 1, note: "Second" } }), ctx({ id }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as View).draft).toMatchObject({ version: 2, hasDraft: false, draftRevision: 2 });

    res = await versionsRoute.GET(req(`/api/workflows/${id}/versions`), ctx({ id }));
    expect(await res.json()).toMatchObject([
      { version: 2, note: "Second", publishedBy: "editor@example.com", changes: "1 step changed" },
      { version: 1, publishedBy: null, changes: null },
    ]);

    res = await versionRoute.GET(req(`/api/workflows/${id}/versions/1`), ctx({ id, version: "1" }));
    expect(((await res.json()) as { graph: WorkflowGraph }).graph).toEqual(simple("v1"));

    res = await restoreRoute.POST(req(`/api/workflows/${id}/versions/1/restore`, { method: "POST", json: { baseRevision: 2 } }), ctx({ id, version: "1" }));
    const restored = (await res.json()) as View;
    expect(restored).toMatchObject({ graph: simple("v1"), draft: { version: 2, hasDraft: true, draftRevision: 3 } });

    res = await draftRoute.DELETE(req(`/api/workflows/${id}/draft?baseRevision=3`, { method: "DELETE" }), ctx({ id }));
    expect(await res.json()).toMatchObject({ graph: simple("v2"), draft: { version: 2, hasDraft: false } });
  });

  it("refuses to publish a draft with errors", async () => {
    await put({ graph: { nodes: [node("o", "output", { name: "result", value: "x" })], edges: [] }, baseRevision: 0 });
    const res = await publishRoute.POST(req(`/api/workflows/${id}/publish`, { method: "POST", json: { baseRevision: 1 } }), ctx({ id }));
    expect(res.status).toBe(422);
  });

  it("the editor's run uses the draft; a plain run uses the published version", async () => {
    await put({ graph: simple("draft"), baseRevision: 0 });
    const run = async (json: unknown) => {
      const res = await runRoute.POST(req(`/api/workflows/${id}/run`, { method: "POST", json: { ...(json as object), wait: true } }), ctx({ id }));
      expect(res.status).toBe(200);
      return JSON.stringify(((await res.json()) as { output: unknown }).output);
    };
    expect(await run({ draft: true })).toContain("draft");
    expect(await run({})).toContain("v1");
  });
});
