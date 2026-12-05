# AgentFlow

A local, single-user app for building AI agents out of visual workflows. Built with Next.js 16, SQLite, LangChain.js, and LangGraph.js.

- **Agents** have a default model, default instructions, memory sessions, and any number of **workflows**.
- **Workflows** are graphs you draw on a React Flow canvas. Each run compiles the graph into a LangGraph `StateGraph`, which gives you parallel branches, conditional routing, loops (bounded by a recursion limit), and streaming.
- **Providers**: Anthropic, OpenAI or any OpenAI-compatible API, and Ollama. Set keys under **Settings**, or with the `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` env vars.

## Quick start

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # engine tests (vitest, mocked models)
```

On first boot the app seeds a **Starter Agent** with four example workflows: Support triage (LLM condition), Research assistant (tool agent), Chat with memory, and Draft → critique loop (cycles). Add an API key in Settings, open a workflow, and click **Run**.

To learn how the pieces fit together, open an agent and click **Add guided tour**. It adds *Support triage — guided tour*, a support desk that uses 12 node types (Set variable, Code, LLM with JSON output, HTTP, Retrieve, Merge all/any, Condition in all three modes, Agent with tools and a sub-workflow, Clear memory, Template, Output), the *Acme Support Handbook* knowledge base (built-in embeddings), and a *Notify on-call* workflow the agent calls as a tool. Every node has **Notes** explaining its role and the `{{paths}}` it reads, and the trigger lists sample inputs for each route.

Data lives in `./data/app.db` (app data) and `./data/checkpoints.db` (LangGraph conversation memory). Set `DATA_DIR` to put it somewhere else.

## Node types

| Category | Nodes |
|---|---|
| Core | Trigger (manual / webhook / cron), Template, Code (sandboxed JS via QuickJS), Output |
| AI | LLM (prompt, optional JSON parsing, optional memory), Agent (`createAgent` tool loop) |
| Logic | Condition (compare / JS expression / LLM yes-no), Set variable, Merge (wait for all / any) |
| Integrations | HTTP Request, plus the webhook and cron triggers |
| Memory & RAG | Retrieve (knowledge base search), Clear memory |

**Agent tools:** calculator, HTTP request (with an optional host allowlist), sandboxed JavaScript, knowledge base search, current time, and **calling other workflows** (each selected workflow becomes a tool).

**Templating** in any config field: `{{input.text}}`, `{{prev}}` / `{{prev.text}}` (the output of the node that fired this one), `{{nodes.<id>.field}}`, `{{vars.name}}`, `{{run.sessionId}}`.

## Triggers

- **Manual**: the Run button, or `POST /api/workflows/:id/run` with `{ "input": {...}, "sessionId": "abc", "wait": true }`.
- **Webhook**: `POST /api/hooks/:workflowId?wait=true&session=abc`. If the trigger has a secret, send it in the `x-webhook-secret` header.
- **Cron**: a node-cron expression, scheduled when the server boots (`src/instrumentation.ts`) and rescheduled whenever a workflow is saved.

## Memory & RAG

- LLM and Agent nodes with **Conversation memory** turned on store their messages in the LangGraph `SqliteSaver`. Each thread is keyed `agentId:sessionId:memoryKey`, and nodes that share a memory key share history. You can view and clear sessions on the agent's page.
- **Knowledge bases**: documents are split with `RecursiveCharacterTextSplitter`, embedded, and stored in SQLite. Embeddings come from the built-in `lexical-v1` embedder (no API key or download; keyword matching that tolerates plurals and typos), from any OpenAI-compatible API, or from Ollama. Anthropic and Groq have no embeddings API. OpenAI-compatible embeddings can use their own key and base URL (Settings → Embeddings), so chat can run on Groq while embeddings go elsewhere. Each knowledge base can switch provider later, and its chunks are re-embedded. Search runs through `SqliteVectorStore`, a LangChain `VectorStore` that does brute-force cosine similarity.

## MCP tools

Add Model Context Protocol servers on the **MCP** page, either by command (stdio, e.g. `npx -y @modelcontextprotocol/server-filesystem ~/notes`) or by URL (Streamable HTTP, falling back to SSE). You can also paste the `mcpServers` JSON from Claude Desktop, Claude Code, or Cursor. Then tick the server in an Agent node's **MCP servers** field. Each of its tools becomes available as `<server>_<tool>`, and the optional **Only these MCP tools** field narrows the list.

- Connections are made through `@langchain/mcp-adapters` and reused across runs, so stdio servers stay running. Editing a server reconnects it.
- stdio servers run as your user, with `PATH`/`HOME` plus the env vars you set. Only add servers you trust.
- Env var and header values are stored in `data/app.db` and are never sent back to the browser.
- **OAuth** (HTTP servers): choose Authentication → OAuth, then click **Connect** on the card to sign in in a popup. Endpoints are discovered per the MCP authorization spec (protected resource metadata → authorization server metadata), with PKCE, the `resource` parameter, refresh tokens, and dynamic client registration when the server supports it and no client ID is entered. Register `http://localhost:3000/api/mcp/oauth/callback` as the redirect URI. Tokens stay in `data/app.db`.
- **Gmail (Google's official server)**: click **Add Gmail (Google)**. It uses `https://gmailmcp.googleapis.com/mcp/v1self`, the endpoint for hosts that can't show approval prompts (no send/reply/forward). Create a *Web application* OAuth client in Google Auth Platform with "Use this client for an AI-powered agent" ticked, enable the Gmail API and Gmail MCP API, and pick only the scopes the agent needs.
- **Google Drive (Google's official server)**: click **Add Google Drive**. It uses `https://drivemcp.googleapis.com/mcp/v1self` (search, read and download files, plus create/update/copy/trash). Setup is the same as Gmail, but enable the Google Drive API and Drive MCP API. By default it asks only for `drive.readonly` (search and read every file you can see); tick `drive.file` if agents should also create or edit files. Then add the `gdrive` server to an Agent node, optionally narrowing it to tools such as `gdrive_search_files` and `gdrive_read_file_content`.
- `tests/fixtures/mcp-server.mjs` is a tiny stdio server (add, echo, whoami) for trying things out: `node /absolute/path/to/tests/fixtures/mcp-server.mjs`.

## Workflow assistant

Click **Ask AI** at the bottom of the workflow editor and describe what you want: *"build a flow that classifies support emails and drafts replies for urgent ones"*, or *"add a step that translates the reply to Spanish"*. The assistant edits the canvas through one checked tool, `edit_workflow`:

- **Checked operations:** every operation is checked against the node catalog (types, config fields, select options, branch handles, knowledge base, workflow and MCP references, valid `{{…}}` paths). Rejected operations come back to the model with a message saying how to fix them, along with the validation report.
- **Live and undoable:** changes appear on the canvas as they happen and save automatically. **Undo changes** / **Redo changes** reverts or reapplies a whole turn.
- **Layout:** new nodes are placed next to their parents, and existing nodes only move to make room for an insert. A starter workflow is laid out from scratch.
- **Model choice:** the gear icon picks the assistant's provider and model, saved in this browser. **Agent default** uses the workflow's agent model. Larger models build better workflows.
- **Free tiers:** rate limits ("try again in 28s") are waited out, and a malformed tool call is resampled.

Code: `src/lib/assistant/` (the draft and the tools), `src/app/api/workflows/[id]/assistant/route.ts` (NDJSON stream), `src/components/editor/ChatDock.tsx`. The node catalog in the prompt is generated from `meta.ts`, so a new node type is available to the assistant automatically.

## Architecture

```
src/engine/
  nodes/meta.ts   client-safe node catalog (ports + config fields, which drive the editor forms)
  nodes/*.ts      server executors          registry.ts   type → executor
  compile.ts      canvas graph → LangGraph StateGraph (edges, conditional edges, joins)
  run.ts          run lifecycle, streamEvents → event bus → SSE (/api/runs/:id/stream)
  validate.ts     graph checks (trigger, required fields, joins, loops without exits)
  tools/          LangChain tools for the Agent node
src/lib/          db access, settings, providers, checkpointer, RAG, scheduler, sandbox
src/components/editor/   React Flow editor (zustand store, palette, config panel, run console)
```

### Adding a node type

1. Add a `NodeMeta` entry to `src/engine/nodes/meta.ts` (ports and fields).
2. Write a `NodeExecutor` that returns `{ output, route?, vars?, results?, usage? }`.
3. Register it in `src/engine/registry.ts`.

The editor, validation, templating, run logging, streaming, and the workflow assistant all pick it up automatically.

## Notes

- Current Claude models reject sampling parameters, so the temperature setting only applies to OpenAI and Ollama. The default model is `claude-opus-5-5`.
- `package.json` → `allowScripts` approves the native build scripts for `better-sqlite3` and `esbuild` (npm 11 blocks install scripts by default).
- There is no authentication: run it locally only.
