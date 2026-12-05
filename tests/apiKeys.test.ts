import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { createApiKey, validateApiKey } from "@/lib/auth/apiKeys";
import { createSession } from "@/lib/auth/session";
import { createUser, deleteUser } from "@/lib/auth/users";
import { proxy } from "@/proxy";
import * as runRoute from "@/app/api/workflows/[id]/run/route";
import * as runsRoute from "@/app/api/workflows/[id]/runs/route";
import * as getRunRoute from "@/app/api/runs/[id]/route";
import * as streamRoute from "@/app/api/runs/[id]/stream/route";
import * as keysRoute from "@/app/api/auth/api-keys/route";
import * as keyRoute from "@/app/api/auth/api-keys/[id]/route";
import * as settingsRoute from "@/app/api/settings/route";
import { edge, makeAgent, makeWorkflow, node } from "./helpers";

const BASE = "http://localhost:3000";

function req(path: string, init: { method?: string; json?: unknown; key?: string; cookie?: string } = {}) {
  const headers: Record<string, string> = { host: "localhost:3000" };
  if (init.json !== undefined) headers["content-type"] = "application/json";
  if (init.key) headers.authorization = `Bearer ${init.key}`;
  if (init.cookie) headers.cookie = init.cookie;
  return new NextRequest(`${BASE}${path}`, { method: init.method ?? "GET", headers, body: init.json !== undefined ? JSON.stringify(init.json) : undefined });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

const greeter = () =>
  makeWorkflow(makeAgent(), {
    nodes: [node("t", "trigger"), node("tpl", "template", { template: "Hello {{input.name}}" }), node("out", "output", { name: "result", value: "{{prev.text}}" })],
    edges: [edge("t", "tpl"), edge("tpl", "out")],
  });

let userId: string;
beforeEach(async () => {
  db.delete(schema.users).run();
  userId = (await createUser({ email: "dev@example.com", name: "Dev", password: "password123", role: "member" })).id;
});

describe("API keys", () => {
  it("stores only a hash and shows a prefix", () => {
    const { key, apiKey } = createApiKey(userId, { name: "CI" });
    expect(key).toMatch(/^af_[A-Za-z0-9_-]{43}$/);
    expect(key.startsWith(apiKey.prefix)).toBe(true);
    const row = db.select().from(schema.apiKeys).get()!;
    expect(row.hash).not.toContain(key);
    expect(JSON.stringify(apiKey)).not.toContain(key);
  });

  it("runs a workflow with a key and records it as an api run", async () => {
    const wf = greeter();
    const { key } = createApiKey(userId, { name: "script" });
    const res = await runRoute.POST(req(`/api/workflows/${wf}/run`, { method: "POST", key, json: { input: { name: "Ada" }, wait: true } }), ctx(wf));
    expect(res.status).toBe(200);
    const outcome = await res.json();
    expect(outcome.status).toBe("succeeded");
    const run = db.select().from(schema.runs).where(eq(schema.runs.workflowId, wf)).get()!;
    expect(run.trigger).toBe("api");

    const one = await getRunRoute.GET(req(`/api/runs/${run.id}`, { key }), ctx(run.id));
    expect((await one.json()).run.id).toBe(run.id);
    const list = await runsRoute.GET(req(`/api/workflows/${wf}/runs`, { key }), ctx(wf));
    expect((await list.json()).length).toBeGreaterThan(0);
    const stream = await streamRoute.GET(req(`/api/runs/${run.id}/stream`, { key }), ctx(run.id));
    expect(stream.headers.get("content-type")).toMatch(/text\/event-stream/);
    expect(validateApiKey(key)?.key.lastUsedAt).toBeTruthy();
  });

  it("limits a key to its workflows", async () => {
    const allowed = greeter();
    const other = greeter();
    const { key } = createApiKey(userId, { name: "scoped", workflowIds: [allowed] });
    expect((await runRoute.POST(req(`/api/workflows/${other}/run`, { method: "POST", key, json: {} }), ctx(other))).status).toBe(403);
    expect((await runsRoute.GET(req(`/api/workflows/${other}/runs`, { key }), ctx(other))).status).toBe(403);

    // A run of the other workflow, started by someone signed in, stays hidden from the key.
    const { token } = createSession(userId);
    const started = await runRoute.POST(req(`/api/workflows/${other}/run`, { method: "POST", cookie: `af_session=${token}`, json: {} }), ctx(other));
    const { runId } = await started.json();
    expect(runId).toBeTruthy();
    expect((await getRunRoute.GET(req(`/api/runs/${runId}`, { key }), ctx(runId))).status).toBe(403);
    expect((await streamRoute.GET(req(`/api/runs/${runId}/stream`, { key }), ctx(runId))).status).toBe(403);

    expect((await runRoute.POST(req(`/api/workflows/${allowed}/run`, { method: "POST", key, json: {} }), ctx(allowed))).status).toBe(200);
  });

  it("is refused everywhere except the run endpoints", async () => {
    const { key } = createApiKey(userId, { name: "x" });
    const GET = settingsRoute.GET as unknown as (r: Request) => Promise<Response>;
    const res = await GET(req("/api/settings", { key }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("api_key_not_allowed");
    // Keys can't mint more keys.
    expect((await keysRoute.POST(req("/api/auth/api-keys", { method: "POST", key, json: { name: "y" } }))).status).toBe(403);
  });

  it("rejects unknown, expired, revoked and orphaned keys", async () => {
    const wf = greeter();
    const call = (key: string) => runRoute.POST(req(`/api/workflows/${wf}/run`, { method: "POST", key, json: {} }), ctx(wf));
    const bad = await call("af_not-a-real-key");
    expect(bad.status).toBe(401);
    expect((await bad.json()).code).toBe("invalid_api_key");

    const expiring = createApiKey(userId, { name: "e", expiresInDays: 1 });
    db.update(schema.apiKeys).set({ expiresAt: Date.now() - 1 }).run();
    expect((await call(expiring.key)).status).toBe(401);

    const { token } = createSession(userId);
    const cookie = `af_session=${token}`;
    const revoked = createApiKey(userId, { name: "r" });
    expect((await keyRoute.DELETE(req(`/api/auth/api-keys/${revoked.apiKey.id}`, { method: "DELETE", cookie }), ctx(revoked.apiKey.id))).status).toBe(200);
    expect((await call(revoked.key)).status).toBe(401);

    const orphan = createApiKey(userId, { name: "o" });
    deleteUser(userId);
    expect((await call(orphan.key)).status).toBe(401);
  });

  it("lets owners manage only their own keys", async () => {
    const other = await createUser({ email: "other@example.com", name: "", password: "password123", role: "member" });
    const theirs = createApiKey(other.id, { name: "theirs" });
    const { token } = createSession(userId);
    const cookie = `af_session=${token}`;

    const created = await keysRoute.POST(req("/api/auth/api-keys", { method: "POST", cookie, json: { name: "mine", expiresInDays: 30 } }));
    const body = await created.json();
    expect(body.key).toMatch(/^af_/);
    expect(body.apiKey.expiresAt).toBeGreaterThan(Date.now());

    const list = await (await keysRoute.GET(req("/api/auth/api-keys", { cookie }))).json();
    expect(list.apiKeys.map((k: { name: string }) => k.name)).toEqual(["mine"]);
    expect((await keyRoute.DELETE(req(`/api/auth/api-keys/${theirs.apiKey.id}`, { method: "DELETE", cookie }), ctx(theirs.apiKey.id))).status).toBe(404);
  });

  it("rejects scopes naming workflows that don't exist", () => {
    expect(() => createApiKey(userId, { name: "x", workflowIds: ["nope"] })).toThrow(/no longer exists/);
    expect(() => createApiKey(userId, { name: "x", workflowIds: [] })).toThrow(/at least one/);
  });

  it("passes bearer requests through the proxy for the API only", () => {
    const headers = { authorization: "Bearer af_x" };
    expect(proxy(new NextRequest(`${BASE}/api/workflows/w/run`, { method: "POST", headers })).headers.get("x-middleware-next")).toBe("1");
    expect(proxy(new NextRequest(`${BASE}/settings`, { headers })).status).toBe(307);
  });
});
