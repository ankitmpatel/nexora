import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq, like } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { hashPassword, verifyPassword, checkPasswordPolicy } from "@/lib/auth/password";
import { createSession, validateSessionToken } from "@/lib/auth/session";
import { createResetLink, completePasswordReset, inspectResetToken } from "@/lib/auth/reset";
import { setAuthConfig } from "@/lib/auth/config";
import { safeNext } from "@/lib/auth/constants";
import { createUser } from "@/lib/auth/users";
import { proxy } from "@/proxy";
import * as setupRoute from "@/app/api/auth/setup/route";
import * as loginRoute from "@/app/api/auth/login/route";
import * as logoutRoute from "@/app/api/auth/logout/route";
import * as meRoute from "@/app/api/auth/me/route";
import * as passwordRoute from "@/app/api/auth/password/route";
import * as forgotRoute from "@/app/api/auth/forgot/route";
import * as resetRoute from "@/app/api/auth/reset/route";
import * as usersRoute from "@/app/api/auth/users/route";
import * as userRoute from "@/app/api/auth/users/[id]/route";
import * as configRoute from "@/app/api/auth/config/route";
import * as settingsRoute from "@/app/api/settings/route";
import * as mcpRoute from "@/app/api/mcp/route";
import * as mcpServerRoute from "@/app/api/mcp/[id]/route";
import * as mcpImportRoute from "@/app/api/mcp/import/route";
import * as mcpOAuthRoute from "@/app/api/mcp/[id]/oauth/route";

const BASE = "http://localhost:3000";
let ip = 0;

/** A request from a fresh client IP (so rate limits don't carry over between tests). */
function req(path: string, init: { method?: string; json?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { host: "localhost:3000", "x-forwarded-for": `10.0.0.${++ip % 250}`, ...init.headers };
  if (init.json !== undefined) headers["content-type"] = "application/json";
  if (init.cookie) headers.cookie = init.cookie;
  return new NextRequest(`${BASE}${path}`, { method: init.method ?? "GET", headers, body: init.json !== undefined ? JSON.stringify(init.json) : undefined });
}

const sessionCookieOf = (res: Response) => {
  const m = /af_session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "");
  return m ? `af_session=${m[1]}` : "";
};

const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

async function signIn(email: string, password: string) {
  const res = await loginRoute.POST(req("/api/auth/login", { method: "POST", json: { email, password } }));
  expect(res.status).toBe(200);
  return sessionCookieOf(res);
}

beforeEach(() => {
  db.delete(schema.users).run();
  db.delete(schema.settings).where(like(schema.settings.key, "auth.%")).run();
});

describe("passwords", () => {
  it("hashes with a salt and verifies", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).not.toBe(b);
    expect(a.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("correct horse battery", a)).toBe(true);
    expect(await verifyPassword("wrong horse battery", a)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });

  it("enforces the policy", () => {
    expect(checkPasswordPolicy("short", 8)).toMatch(/at least 8/);
    expect(checkPasswordPolicy("x".repeat(300), 8)).toMatch(/at most/);
    expect(checkPasswordPolicy("long enough", 8)).toBeNull();
  });
});

describe("sessions", () => {
  it("stores only a hash of the token, and rejects expired sessions", async () => {
    const user = await createUser({ email: "S@Example.com", name: "S", password: "password123", role: "admin" });
    expect(user.email).toBe("s@example.com");
    const { token } = createSession(user.id);
    const row = db.select().from(schema.authSessions).get()!;
    expect(row.id).not.toBe(token);
    expect(validateSessionToken(token)?.user.id).toBe(user.id);
    expect(validateSessionToken("nope")).toBeNull();
    db.update(schema.authSessions).set({ expiresAt: Date.now() - 1 }).run();
    expect(validateSessionToken(token)).toBeNull();
  });

  it("slides the expiry when used", async () => {
    const user = await createUser({ email: "slide@example.com", name: "", password: "password123", role: "admin" });
    const { token } = createSession(user.id);
    db.update(schema.authSessions).set({ lastSeenAt: Date.now() - 3_600_000, expiresAt: Date.now() + 1000 }).run();
    const s = validateSessionToken(token)!;
    expect(s.renewed).toBe(true);
    expect(s.session.expiresAt).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });
});

describe("setup and sign-in", () => {
  it("creates the first admin once, then refuses", async () => {
    const res = await setupRoute.POST(req("/api/auth/setup", { method: "POST", json: { name: "Ada", email: "ada@example.com", password: "password123" } }));
    expect(res.status).toBe(200);
    expect((await res.json()).user).toMatchObject({ email: "ada@example.com", role: "admin" });
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);

    const again = await setupRoute.POST(req("/api/auth/setup", { method: "POST", json: { name: "Eve", email: "eve@example.com", password: "password123" } }));
    expect(again.status).toBe(409);
  });

  it("rejects weak passwords at setup", async () => {
    const res = await setupRoute.POST(req("/api/auth/setup", { method: "POST", json: { name: "Ada", email: "ada@example.com", password: "short" } }));
    expect(res.status).toBe(400);
  });

  it("signs in, reads /me, and signs out", async () => {
    await createUser({ email: "bob@example.com", name: "Bob", password: "password123", role: "member" });
    const bad = await loginRoute.POST(req("/api/auth/login", { method: "POST", json: { email: "bob@example.com", password: "nope" } }));
    expect(bad.status).toBe(400);
    const unknown = await loginRoute.POST(req("/api/auth/login", { method: "POST", json: { email: "nobody@example.com", password: "nope" } }));
    expect((await unknown.json()).error).toBe((await bad.json()).error);

    const cookie = await signIn("BOB@example.com", "password123");
    const me = await meRoute.GET(req("/api/auth/me", { cookie }));
    expect((await me.json()).user.name).toBe("Bob");

    await logoutRoute.POST(req("/api/auth/logout", { method: "POST", cookie }));
    expect((await meRoute.GET(req("/api/auth/me", { cookie }))).status).toBe(401);
  });

  it("rate limits repeated failed sign-ins", async () => {
    await createUser({ email: "rl@example.com", name: "", password: "password123", role: "member" });
    const headers = { "x-forwarded-for": "192.168.9.9" };
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const r = await loginRoute.POST(req("/api/auth/login", { method: "POST", json: { email: "rl@example.com", password: "wrong" }, headers }));
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe("route protection", () => {
  it("requires a session for existing API routes", async () => {
    // Declared without parameters, but Next (and the auth wrapper) still pass the request.
    const GET = settingsRoute.GET as unknown as (r: Request) => Promise<Response>;
    expect((await GET(req("/api/settings"))).status).toBe(401);
    const body = await (await GET(req("/api/settings"))).json();
    expect(body.code).toBe("unauthenticated");
  });

  it("blocks cross-origin writes even with a valid cookie", async () => {
    await createUser({ email: "c@example.com", name: "", password: "password123", role: "admin" });
    const cookie = await signIn("c@example.com", "password123");
    const evil = await settingsRoute.PUT(req("/api/settings", { method: "PUT", json: {}, cookie, headers: { origin: "http://localhost:8080" } }));
    expect(evil.status).toBe(403);
    const ok = await settingsRoute.PUT(req("/api/settings", { method: "PUT", json: {}, cookie, headers: { origin: BASE } }));
    expect(ok.status).toBe(200);
  });

  it("refuses to save a Claude subscription token as the Anthropic API key", async () => {
    await createUser({ email: "k@example.com", name: "", password: "password123", role: "admin" });
    const cookie = await signIn("k@example.com", "password123");
    const res = await settingsRoute.PUT(req("/api/settings", { method: "PUT", json: { anthropic_api_key: " sk-ant-oat01-abc" }, cookie, headers: { origin: BASE } }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/subscription token/);
    expect(db.select().from(schema.settings).where(eq(schema.settings.key, "anthropic_api_key")).get()).toBeUndefined();
  });

  it("keeps user and config management to admins", async () => {
    await createUser({ email: "admin@example.com", name: "", password: "password123", role: "admin" });
    const member = await createUser({ email: "member@example.com", name: "", password: "password123", role: "member" });
    const memberCookie = await signIn("member@example.com", "password123");
    expect((await usersRoute.GET(req("/api/auth/users", { cookie: memberCookie }))).status).toBe(403);
    expect((await configRoute.GET(req("/api/auth/config", { cookie: memberCookie }))).status).toBe(403);

    const adminCookie = await signIn("admin@example.com", "password123");
    expect((await usersRoute.GET(req("/api/auth/users", { cookie: adminCookie }))).status).toBe(200);
    const promote = await userRoute.PATCH(req(`/api/auth/users/${member.id}`, { method: "PATCH", json: { role: "admin" }, cookie: adminCookie }), ctx(member.id));
    expect((await promote.json()).user.role).toBe("admin");
  });

  it("keeps adding and changing MCP servers to admins", async () => {
    await createUser({ email: "mcp-admin@example.com", name: "", password: "password123", role: "admin" });
    await createUser({ email: "mcp-member@example.com", name: "", password: "password123", role: "member" });
    const memberCookie = await signIn("mcp-member@example.com", "password123");
    const adminCookie = await signIn("mcp-admin@example.com", "password123");
    const name = `t_${Date.now()}`;
    const server = { name, transport: "stdio", command: "echo", args: ["hi"] };

    const denied = await mcpRoute.POST(req("/api/mcp", { method: "POST", json: server, cookie: memberCookie }));
    expect(denied.status).toBe(403);
    const imported = await mcpImportRoute.POST(req("/api/mcp/import", { method: "POST", json: { json: JSON.stringify({ mcpServers: { [name]: { command: "echo" } } }) }, cookie: memberCookie }));
    expect(imported.status).toBe(403);

    const created = await mcpRoute.POST(req("/api/mcp", { method: "POST", json: server, cookie: adminCookie }));
    expect(created.status).toBe(200);
    const { id } = await created.json();
    try {
      // Members can still see servers, to pick them in Agent nodes.
      const GET = mcpRoute.GET as unknown as (r: Request) => Promise<Response>;
      expect((await (await GET(req("/api/mcp", { cookie: memberCookie }))).json()).some((s: { id: string }) => s.id === id)).toBe(true);
      expect((await mcpServerRoute.PUT(req(`/api/mcp/${id}`, { method: "PUT", json: { ...server, command: "rm" }, cookie: memberCookie }), ctx(id))).status).toBe(403);
      expect((await mcpServerRoute.DELETE(req(`/api/mcp/${id}`, { method: "DELETE", cookie: memberCookie }), ctx(id))).status).toBe(403);
      expect((await mcpOAuthRoute.POST(req(`/api/mcp/${id}/oauth`, { method: "POST", cookie: memberCookie }), ctx(id))).status).toBe(403);
    } finally {
      expect((await mcpServerRoute.DELETE(req(`/api/mcp/${id}`, { method: "DELETE", cookie: adminCookie }), ctx(id))).status).toBe(200);
    }
  });

  it("never lets the last admin go", async () => {
    const admin = await createUser({ email: "solo@example.com", name: "", password: "password123", role: "admin" });
    const cookie = await signIn("solo@example.com", "password123");
    const demote = await userRoute.PATCH(req(`/api/auth/users/${admin.id}`, { method: "PATCH", json: { role: "member" }, cookie }), ctx(admin.id));
    expect(demote.status).toBe(400);
    const del = await userRoute.DELETE(req(`/api/auth/users/${admin.id}`, { method: "DELETE", cookie }), ctx(admin.id));
    expect(del.status).toBe(400);
  });

  it("does not return the SMTP password", async () => {
    await createUser({ email: "cfg@example.com", name: "", password: "password123", role: "admin" });
    const cookie = await signIn("cfg@example.com", "password123");
    const put = await configRoute.PUT(req("/api/auth/config", { method: "PUT", json: { smtp_host: "smtp.example.com", smtp_password: "hunter2", session_days: "7" }, cookie }));
    const cfg = await put.json();
    expect(cfg.smtp_password).toEqual({ value: "", isSet: true, fromEnv: false });
    expect(cfg.session_days.value).toBe("7");
    const invalid = await configRoute.PUT(req("/api/auth/config", { method: "PUT", json: { session_days: "0" }, cookie }));
    expect(invalid.status).toBe(400);
  });
});

describe("proxy", () => {
  it("redirects pages and rejects API calls without a cookie", () => {
    const page = proxy(new NextRequest(`${BASE}/workflows/abc?x=1`));
    expect(page.status).toBe(307);
    expect(page.headers.get("location")).toBe(`${BASE}/login?next=%2Fworkflows%2Fabc%3Fx%3D1`);
    expect(proxy(new NextRequest(`${BASE}/api/agents`)).status).toBe(401);
  });

  it("lets public pages, auth endpoints, webhooks and signed-in requests through", () => {
    for (const path of ["/login", "/forgot-password", "/reset-password", "/api/auth/login", "/api/hooks/wf1"]) {
      expect(proxy(new NextRequest(`${BASE}${path}`)).headers.get("x-middleware-next")).toBe("1");
    }
    const withCookie = new NextRequest(`${BASE}/settings`, { headers: { cookie: "af_session=abc" } });
    expect(withCookie.cookies.has("af_session")).toBe(true);
    expect(proxy(withCookie).headers.get("x-middleware-next")).toBe("1");
  });

  it("only follows same-origin `next` targets", () => {
    expect(safeNext("/workflows/1")).toBe("/workflows/1");
    expect(safeNext("//evil.com")).toBe("/");
    expect(safeNext("/\\evil.com")).toBe("/");
    expect(safeNext("https://evil.com")).toBe("/");
    expect(safeNext("/login")).toBe("/");
  });
});

describe("password reset", () => {
  it("works once, signs out other sessions, and expires", async () => {
    const user = await createUser({ email: "r@example.com", name: "", password: "password123", role: "member" });
    const old = createSession(user.id).token;
    const { link } = createResetLink(user.id);
    expect(link.startsWith("http://localhost:3000/reset-password?token=")).toBe(true);
    const token = new URL(link).searchParams.get("token")!;
    expect(inspectResetToken(token)).toEqual({ email: "r@example.com" });

    await expect(completePasswordReset(token, "short")).rejects.toThrow(/at least/);
    await completePasswordReset(token, "brand new password");
    expect(validateSessionToken(old)).toBeNull();
    await expect(completePasswordReset(token, "another password")).rejects.toThrow(/invalid|used/);
    expect(await signIn("r@example.com", "brand new password")).toMatch(/af_session=/);

    const second = new URL(createResetLink(user.id).link).searchParams.get("token")!;
    db.update(schema.passwordResets).set({ expiresAt: Date.now() - 1 }).run();
    expect(inspectResetToken(second)).toBeNull();
  });

  it("uses the configured app URL, not the request's Host header", async () => {
    const user = await createUser({ email: "u@example.com", name: "", password: "password123", role: "member" });
    setAuthConfig({ app_url: "https://flows.example.com/" });
    expect(createResetLink(user.id).link.startsWith("https://flows.example.com/reset-password?token=")).toBe(true);
  });

  it("answers the same for known and unknown emails, and logs the link without SMTP", async () => {
    await createUser({ email: "known@example.com", name: "", password: "password123", role: "member" });
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const known = await forgotRoute.POST(req("/api/auth/forgot", { method: "POST", json: { email: "known@example.com" } }));
    const unknown = await forgotRoute.POST(req("/api/auth/forgot", { method: "POST", json: { email: "unknown@example.com" } }));
    expect(await known.json()).toEqual(await unknown.json());
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
    expect(String(log.mock.calls[0][0])).toMatch(/reset-password\?token=/);
    log.mockRestore();
  });

  it("signs in through the reset endpoint and changes passwords with the current one", async () => {
    const user = await createUser({ email: "p@example.com", name: "", password: "password123", role: "member" });
    const token = new URL(createResetLink(user.id).link).searchParams.get("token")!;
    const res = await resetRoute.POST(req("/api/auth/reset", { method: "POST", json: { token, password: "reset password 1" } }));
    expect(res.status).toBe(200);
    const cookie = sessionCookieOf(res);
    const other = await signIn("p@example.com", "reset password 1");

    const wrong = await passwordRoute.POST(req("/api/auth/password", { method: "POST", json: { currentPassword: "nope", newPassword: "another one 22" }, cookie }));
    expect(wrong.status).toBe(400);
    const ok = await passwordRoute.POST(req("/api/auth/password", { method: "POST", json: { currentPassword: "reset password 1", newPassword: "another one 22" }, cookie }));
    expect(ok.status).toBe(200);
    // This session stays; the other one is signed out.
    expect((await meRoute.GET(req("/api/auth/me", { cookie }))).status).toBe(200);
    expect((await meRoute.GET(req("/api/auth/me", { cookie: other }))).status).toBe(401);
  });
});
