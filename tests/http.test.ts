import { describe, it, expect, vi, afterEach } from "vitest";
import { httpRequest } from "@/engine/tools/http";

const respond = (text: string, contentType: string) =>
  vi.stubGlobal("fetch", async () => new Response(text, { status: 200, headers: { "content-type": contentType } }));

afterEach(() => vi.unstubAllGlobals());

describe("httpRequest body parsing", () => {
  it("parses JSON even when the server labels it text/plain", async () => {
    respond('{\n  "current_condition": [{ "temp_C": "18" }]\n}\n', "text/plain; charset=utf-8");
    const r = await httpRequest({ url: "https://example.com/w", method: "GET" });
    expect(r.body).toEqual({ current_condition: [{ temp_C: "18" }] });
  });

  it("leaves real text alone, including text that merely starts with a bracket", async () => {
    respond("[INFO] all good", "text/plain");
    expect((await httpRequest({ url: "https://example.com/t", method: "GET" })).body).toBe("[INFO] all good");
    respond("{ not json }", "text/plain");
    expect((await httpRequest({ url: "https://example.com/t", method: "GET" })).body).toBe("{ not json }");
  });
});
