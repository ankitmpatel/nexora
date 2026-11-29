#!/usr/bin/env node
// Minimal MCP server over stdio (newline-delimited JSON-RPC) for tests and local trials.
// Tools: add(a, b), echo(text), whoami() → value of the GREETING env var.
import { createInterface } from "node:readline";

const TOOLS = [
  { name: "add", description: "Add two numbers.", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] } },
  { name: "echo", description: "Echo the text back.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "whoami", description: "Return the GREETING environment variable.", inputSchema: { type: "object", properties: {} } },
];

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const text = (t) => ({ content: [{ type: "text", text: String(t) }] });

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return; // notification
  switch (method) {
    case "initialize":
      return send({ id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "test-mcp", version: "1.0.0" } } });
    case "ping":
      return send({ id, result: {} });
    case "tools/list":
      return send({ id, result: { tools: TOOLS } });
    case "tools/call": {
      const { name, arguments: a = {} } = params;
      if (name === "add") return send({ id, result: text(Number(a.a) + Number(a.b)) });
      if (name === "echo") return send({ id, result: text(a.text) });
      if (name === "whoami") return send({ id, result: text(process.env.GREETING ?? "(unset)") });
      return send({ id, result: { ...text(`Unknown tool: ${name}`), isError: true } });
    }
    default:
      return send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
});
