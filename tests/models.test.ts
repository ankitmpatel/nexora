import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";

const { db, schema } = await import("@/db/client");
const catalog = await import("@/lib/llm/catalog");
const { getChatModel, ProviderConfigError } = await import("@/lib/llm/providers");
const { setSettings } = await import("@/lib/settings");

const find = (provider: string, model: string) => catalog.getCatalog().models.find((m) => m.provider === provider && m.model === model);

let agentId: string;
let wfId: string;

beforeAll(() => {
  // Start from an unseeded catalog regardless of what other test files did.
  db.delete(schema.llmModels).run();
  db.delete(schema.llmProviders).run();
  agentId = makeAgent(); // anthropic / claude-opus-5-5
  wfId = makeWorkflow(agentId, {
    nodes: [
      node("t", "trigger"),
      node("a", "llm", { prompt: "hi" }), // inherits the agent default
      node("b", "llm", { prompt: "hi", provider: "ollama", model: "qwen-custom" }),
      node("c", "llm", { prompt: "hi", provider: "ollama", model: "qwen-custom" }),
    ],
    edges: [edge("t", "a"), edge("a", "b"), edge("b", "c")],
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("model catalog", () => {
  it("seeds built-in suggestions plus models already in use", () => {
    expect(find("anthropic", "claude-sonnet-5-5")).toMatchObject({ enabled: true, source: "builtin", inCatalog: true });
    // Ollama gets no built-ins, but a model a workflow runs is kept and enabled.
    expect(find("ollama", "llama3.2")).toBeUndefined();
    expect(find("ollama", "qwen-custom")).toMatchObject({ enabled: true, source: "custom" });
  });

  it("reports usage, including nodes that inherit the agent default", () => {
    const opus = find("anthropic", "claude-opus-5-5")!;
    expect(opus.usage.agents.map((a) => a.id)).toContain(agentId);
    expect(opus.usage.workflows.find((w) => w.id === wfId)?.nodes).toBe(1);
    expect(find("ollama", "qwen-custom")!.usage.workflows.find((w) => w.id === wfId)?.nodes).toBe(2);
  });

  it("lists referenced models that aren't in the catalog", () => {
    makeWorkflow(agentId, { nodes: [node("t", "trigger"), node("x", "agent", { provider: "openai", model: "gpt-typed-later" })], edges: [edge("t", "x")] });
    expect(find("openai", "gpt-typed-later")).toMatchObject({ inCatalog: false, enabled: false });
    catalog.setModelEnabled("openai", "gpt-typed-later", true);
    expect(find("openai", "gpt-typed-later")).toMatchObject({ inCatalog: true, enabled: true, source: "custom" });
  });

  it("adds, toggles, and removes models; only custom ones can be removed", () => {
    catalog.addModel("anthropic", "  my-finetune  ");
    expect(find("anthropic", "my-finetune")).toMatchObject({ enabled: true, source: "custom" });
    catalog.setModelEnabled("anthropic", "my-finetune", false);
    expect(find("anthropic", "my-finetune")?.enabled).toBe(false);
    catalog.removeModel("anthropic", "my-finetune");
    expect(find("anthropic", "my-finetune")).toBeUndefined();
    expect(() => catalog.removeModel("anthropic", "claude-haiku-5-5")).toThrow(/Only custom/);
    expect(() => catalog.addModel("nope", "x")).toThrow(/Unknown provider/);
  });

  it("refreshes from Ollama: switches models on when none are, drops embedding models, marks unlisted ones", async () => {
    catalog.setModelEnabled("ollama", "qwen-custom", false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          models: [
            { name: "llama3.2:latest", details: { family: "llama", parameter_size: "3.2B" } },
            { name: "nomic-embed-text:latest", details: { family: "nomic-bert" } },
          ],
        }),
      ),
    );
    const r = await catalog.refreshProviderModels("ollama");
    expect(r).toEqual({ ok: true, found: 1, added: 1 });
    expect(find("ollama", "llama3.2")).toMatchObject({ enabled: true, source: "discovered", available: true, label: "3.2B · llama" });
    expect(find("ollama", "nomic-embed-text")).toBeUndefined();
    expect(find("ollama", "qwen-custom")?.available).toBe(false);
    expect(catalog.providerStatuses().find((p) => p.id === "ollama")).toMatchObject({ lastError: null });
  });

  it("refreshes from OpenAI: new models arrive switched off, non-chat models are skipped", async () => {
    setSettings({ openai_api_key: "sk-test" });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [{ id: "gpt-5" }, { id: "gpt-9-preview" }, { id: "whisper-1" }, { id: "text-embedding-3-small" }] })));
    const r = await catalog.refreshProviderModels("openai");
    expect(r).toMatchObject({ ok: true, found: 2, added: 1 });
    expect(find("openai", "gpt-9-preview")).toMatchObject({ enabled: false, source: "discovered" });
    expect(find("openai", "whisper-1")).toBeUndefined();
    setSettings({ openai_api_key: "" });
  });

  it("records a failed refresh on the provider", async () => {
    setSettings({ anthropic_api_key: "sk-ant-bad" });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "invalid x-api-key" } }, { status: 401, statusText: "Unauthorized" })));
    const r = await catalog.refreshProviderModels("anthropic");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/401.*invalid x-api-key/);
    expect(catalog.providerStatuses().find((p) => p.id === "anthropic")?.lastError).toMatch(/401/);
  });

  it("explains that a Claude subscription token isn't an API key, without calling the API", async () => {
    setSettings({ anthropic_api_key: "sk-ant-oat01-abc" });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => getChatModel({ provider: "anthropic", model: "claude-opus-5-5" })).toThrow(/subscription token/);
    const r = await catalog.refreshProviderModels("anthropic");
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/console\.anthropic\.com/) });
    expect(fetchSpy).not.toHaveBeenCalled();
    setSettings({ anthropic_api_key: "sk-ant-api03-abc" });
    expect(() => getChatModel({ provider: "anthropic", model: "claude-opus-5-5" })).not.toThrow();
    setSettings({ anthropic_api_key: "" });
  });

  it("refuses to build a chat model for a provider that is off", () => {
    catalog.setProviderEnabled("ollama", false);
    expect(() => getChatModel({ provider: "ollama", model: "llama3.2" })).toThrow(ProviderConfigError);
    expect(() => getChatModel({ provider: "ollama", model: "llama3.2" })).toThrow(/turned off/);
    catalog.setProviderEnabled("ollama", true);
    expect(() => getChatModel({ provider: "ollama", model: "llama3.2" })).not.toThrow();
  });

  it("uses the saved default model", () => {
    setSettings({ default_provider: "ollama", default_model: "llama3.2" });
    expect(catalog.getCatalog().defaults).toEqual({ provider: "ollama", model: "llama3.2" });
    setSettings({ default_provider: "", default_model: "" });
    expect(catalog.getCatalog().defaults).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
  });
});

describe("seeding with an OpenAI-compatible host", () => {
  it("skips OpenAI's built-in ids when the base URL points elsewhere", () => {
    db.delete(schema.llmModels).run();
    db.delete(schema.llmProviders).run();
    setSettings({ openai_base_url: "https://api.groq.com/openai/v1" });
    expect(find("openai", "gpt-5")).toBeUndefined();
    expect(find("anthropic", "claude-opus-5-5")?.source).toBe("builtin");
    setSettings({ openai_base_url: "" });
  });
});
