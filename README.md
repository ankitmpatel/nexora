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

The editor, validation, templating, run logging, and streaming all pick it up automatically.

## Notes

- Current Claude models reject sampling parameters, so the temperature setting only applies to OpenAI and Ollama. The default model is `claude-opus-5-5`.
- `package.json` → `allowScripts` approves the native build scripts for `better-sqlite3` and `esbuild` (npm 11 blocks install scripts by default).
- There is no authentication: run it locally only.
