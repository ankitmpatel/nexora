import { describe, it, expect, vi, afterAll } from "vitest";
import path from "node:path";
import { nanoid } from "nanoid";
import { AIMessage } from "@langchain/core/messages";
import { ScriptedChatModel } from "./fakeModel";
import { makeAgent, makeWorkflow, node, edge } from "./helpers";

let fakeModel: ScriptedChatModel;
vi.mock("@/lib/llm/providers", () => ({ getChatModel: () => fakeModel, ProviderConfigError: class extends Error {} }));

const { db, schema } = await import("@/db/client");
const { closeMcpServer, getMcpServer, loadServerTools, mcpToolsFor, parseMcpJson, mergeSecrets, publicServer, SECRET_MASK } = await import("@/lib/mcp");
const { runWorkflow } = await import("@/engine/run");

const FIXTURE = path.join(__dirname, "fixtures", "mcp-server.mjs");
const created: string[] = [];
function addServer(name: string, extra: Partial<typeof schema.mcpServers.$inferInsert> = {}) {
  const id = nanoid();
  db.insert(schema.mcpServers).values({ id, name, transport: "stdio", command: process.execPath, args: [FIXTURE], ...extra }).run();
  created.push(id);
  return id;
}
afterAll(async () => {
  for (const id of created) await closeMcpServer(id);
});

describe("MCP", () => {
  it("parses Claude Desktop style config", () => {
    expect(
      parseMcpJson({ mcpServers: { fs: { command: "npx", args: ["-y", "srv", "/tmp"], env: { A: 1 } }, remote: { url: "https://x.test/mcp", headers: { Authorization: "Bearer t" } } } }),
    ).toEqual([
      { name: "fs", transport: "stdio", command: "npx", args: ["-y", "srv", "/tmp"], env: { A: "1" }, cwd: "" },
      { name: "remote", transport: "http", url: "https://x.test/mcp", headers: { Authorization: "Bearer t" } },
    ]);
    expect(() => parseMcpJson({ mcpServers: { bad: {} } })).toThrow(/command.*url/);
  });

  it("masks secrets for the browser and keeps them on save", () => {
    const id = addServer("masked", { env: { TOKEN: "secret" } });
    expect(publicServer(getMcpServer(id)!).env).toEqual({ TOKEN: SECRET_MASK });
    expect(mergeSecrets({ TOKEN: SECRET_MASK, NEW: "x" }, { TOKEN: "secret" })).toEqual({ TOKEN: "secret", NEW: "x" });
  });

  it("connects over stdio, lists and calls tools, and records them", async () => {
    const id = addServer("demo", { env: { GREETING: "hello from env" } });
    const tools = await loadServerTools(getMcpServer(id)!);
    expect(tools.map((t) => t.name)).toEqual(["demo_add", "demo_echo", "demo_whoami"]);
    expect(await tools[0].invoke({ a: 2, b: 40 })).toBe("42");
    expect(await tools[2].invoke({})).toBe("hello from env");
    expect(getMcpServer(id)).toMatchObject({ lastError: null, tools: [{ name: "demo_add" }, { name: "demo_echo" }, { name: "demo_whoami" }] });
    expect((await mcpToolsFor([id], ["demo_echo"])).map((t) => t.name)).toEqual(["demo_echo"]);
    await expect(mcpToolsFor([id], ["demo_nope"])).rejects.toThrow(/Unknown MCP tool.*demo_add/);
  });

  it("reports a server that cannot start", async () => {
    const id = addServer("broken", { command: "definitely-not-a-real-binary-xyz", args: [] });
    await expect(loadServerTools(getMcpServer(id)!)).rejects.toThrow(/MCP server "broken"/);
    expect(getMcpServer(id)!.lastError).toBeTruthy();
    const off = addServer("off", { enabled: false });
    await expect(mcpToolsFor([off])).rejects.toThrow(/disabled/);
  });

  it("gives an Agent node the server's tools", async () => {
    const id = addServer("calc");
    fakeModel = new ScriptedChatModel([
      new AIMessage({ content: "", tool_calls: [{ id: "c1", name: "calc_add", args: { a: 19, b: 23 } }] }),
      (msgs) => new AIMessage(`Sum is ${msgs[msgs.length - 1].content}`),
    ]);
    const wf = makeWorkflow(makeAgent(), {
      nodes: [node("t", "trigger"), node("ag", "agent", { prompt: "{{input.text}}", tools: [], mcpServerIds: [id] })],
      edges: [edge("t", "ag")],
    });
    const run = await runWorkflow({ workflowId: wf, input: { text: "add 19 and 23" } });
    expect(run.status).toBe("succeeded");
    expect(run.output).toMatchObject({ text: "Sum is 42", steps: [{ tool: "calc_add", input: { a: 19, b: 23 }, output: "42" }] });
  });
});
