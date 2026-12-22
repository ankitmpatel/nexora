<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/nexora-logo-dark.png">
    <img src="docs/assets/nexora-logo.png" alt="Nexora" width="480">
  </picture>
</p>

<h3 align="center">Draw the workflow. Ship the agent.</h3>

<p align="center">
  Nexora is a self-hosted, visual builder for AI agents.<br>
  Sketch the flow on a canvas, run it on LangGraph, and see every token, trace and dollar it spends.
</p>

<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white">
  <img alt="LangGraph.js" src="https://img.shields.io/badge/LangGraph.js-powered-2563EB">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-self--hosted-8B2CF5?logo=sqlite&logoColor=white">
  <img alt="MCP" src="https://img.shields.io/badge/MCP-ready-06B6D4">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#node-types">Node types</a> ·
  <a href="#workflow-assistant">Workflow assistant</a> ·
  <a href="#observability-tokens-cost-traces-and-audit">Observability</a> ·
  <a href="#mcp-tools">MCP tools</a> ·
  <a href="#architecture">Architecture</a>
</p>

---

## Why Nexora

- **Draw it, don't wire it.** Workflows are graphs on a canvas. Each run compiles to a LangGraph `StateGraph`, so you get parallel branches, conditional routing, loops and streaming without writing the plumbing.
- **Describe it, and it builds itself.** Tell the workflow assistant *"classify support emails and draft replies for the urgent ones"* and watch the nodes appear. Every change is checked and can be undone.
- **Every model, one canvas.** Use Anthropic, OpenAI or any OpenAI-compatible API, and Ollama, side by side in the same workflow.
- **Plugs into everything.** MCP servers (including Gmail and Google Drive), HTTP, webhooks, cron, knowledge bases, and other workflows called as tools.
- **Know what every run costs.** Tokens and USD per step and per run, a full trace waterfall, and an append-only audit log that shows if any event was changed.
- **Your server, your data.** One Next.js app and two SQLite files. Add your team with sign-in, roles and API keys.

## See it in action

<p align="center">
  <img src="docs/assets/screenshots/support-triage-workflow.png" alt="The Support triage workflow in the Nexora editor: a trigger feeds an LLM yes/no condition that routes to an escalation note or a friendly reply, with the condition's settings open on the right" width="800"><br>
  <sub><b>Draw it.</b> The <i>Support triage</i> starter workflow: an LLM decides whether a message is urgent and routes it to an escalation note or a friendly reply.</sub>
</p>

<p align="center">
  <img src="docs/assets/screenshots/ai-workflow-assistant.png" alt="The workflow assistant panel open over the canvas, with suggested requests and a prompt asking it to add a translation step" width="800"><br>
  <sub><b>Describe it.</b> Ask the workflow assistant for a change in plain English and it edits the canvas for you. Every turn can be undone.</sub>
</p>

<p align="center">
  <img src="docs/assets/screenshots/login.png" alt="The Nexora sign-in page" width="560"><br>
  <sub><b>Own it.</b> Self-hosted, with sign-in, admin and member roles, and API keys for scripts.</sub>
</p>

## What's inside

Built with Next.js 16, SQLite, LangChain.js, and LangGraph.js.

- **Agents** have a default model, default instructions, memory sessions, and any number of **workflows**.
- **Workflows** are graphs you draw on a React Flow canvas. You edit a draft and publish it as a new version, so work in progress never runs by accident. Each run compiles the graph into a LangGraph `StateGraph`, which gives you parallel branches, conditional routing, loops (bounded by a recursion limit), and streaming.
- **Providers**: Anthropic, OpenAI or any OpenAI-compatible API, and Ollama. Set keys under **Settings**, or with the `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` env vars.

## Quick start

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # engine tests (vitest, mocked models)
```

On first visit you're sent to **/setup** to create the admin account; after that, everything needs a sign-in (see [Authentication](#authentication)).

On first boot the app seeds a **Starter Agent** with four example workflows: Support triage (LLM condition), Research assistant (tool agent), Chat with memory, and Draft → critique loop (cycles). Add an API key in Settings, open a workflow, and click **Run**.

To learn how the pieces fit together, open an agent and click **Add example**. **Support triage: guided tour** adds *Support triage — guided tour*, a support desk that uses 12 node types (Set variable, Code, LLM with JSON output, HTTP, Retrieve, Merge all/any, Condition in all three modes, Agent with tools and a sub-workflow, Clear memory, Template, Output), the *Acme Support Handbook* knowledge base (built-in embeddings), and a *Notify on-call* workflow the agent calls as a tool. Every node has **Notes** explaining its role and the `{{paths}}` it reads, and the trigger lists sample inputs for each route. **Order digest** adds an automation example: *For each* runs a *Handle one order* workflow per order, a *Switch* routes each order by status, and *Send email* mails the digest (set to continue on error, so it runs without SMTP).

Data lives in `./data/app.db` (app data) and `./data/checkpoints.db` (LangGraph conversation memory). Set `DATA_DIR` to put it somewhere else.

## Authentication

Every page and API route needs a signed-in user, except the sign-in pages and webhook triggers (`/api/hooks/*`, which use their own secret).

- **First run:** `/setup` creates the first account, an **admin**, and closes once any account exists. There is no public sign-up: admins add people in **Settings → Users & sign-in** as *member* (uses the app) or *admin* (also manages users, sign-in settings and MCP servers). All accounts share the same agents, workflows and settings.
- **Sessions:** passwords are hashed with scrypt; the `af_session` cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS. Sessions live in `data/app.db` (only a SHA-256 of the token is stored), slide while in use, and can be signed out from Settings. Changing or resetting a password signs out the account's other sessions. Cross-origin `POST`/`PUT`/`PATCH`/`DELETE` requests are rejected, and sign-in and reset requests are rate limited.
- **Forgot password:** `/forgot-password` emails a one-time link that expires in 60 minutes. The reply is the same whether or not the email has an account. Without SMTP set up, the link is written to the server log. Admins can also create a link for anyone in Settings → Users & sign-in, and if you're locked out entirely, run `npm run auth:reset-link -- you@example.com`.
- **Configuration** (Settings → Users & sign-in → Sign-in settings, admins only; env vars are fallbacks):

| Setting | Env var | Default |
|---|---|---|
| App URL (used in reset links) | `APP_URL` | `http://localhost:$PORT` |
| Stay signed in for (days) | `AUTH_SESSION_DAYS` | 30 |
| Minimum password length | `AUTH_PASSWORD_MIN_LENGTH` | 8 |
| SMTP host / port / TLS | `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | — / 587 / false |
| SMTP username / password / from | `SMTP_USER` / `SMTP_PASSWORD` / `SMTP_FROM` | — |

  Set **App URL** when the app isn't at `http://localhost:3000`. Reset links never use the request's `Host` header, because that can be forged. **Send test email** checks the SMTP settings.

### API keys

Scripts call workflows with an API key instead of a browser session. Create one in **Settings → API keys**. It's shown once, so copy it then.

```bash
curl -X POST http://localhost:3000/api/workflows/<workflow-id>/run \
  -H "Authorization: Bearer af_…" \
  -H "content-type: application/json" \
  -d '{"input": {"text": "hello"}, "wait": true}'
```

- **Where keys work:** only on the run endpoints: `POST /api/workflows/:id/run`, `GET /api/workflows/:id/runs`, `GET /api/runs/:id`, `GET /api/runs/:id/stream`, `POST /api/runs/:id/cancel`, `POST /api/runs/:id/rerun` and `POST /api/runs/:id/retry`. Any other endpoint answers `403` to a key, so a leaked key can't edit workflows, read settings or create more keys.
- **Who a key acts as:** its owner. Runs it starts show the trigger `api`. A key can be limited to chosen workflows and can expire after 30 days, 90 days or a year. Revoking it, or deleting its owner, stops it at once. Changing a password doesn't revoke keys.
- **How keys are stored:** only as a SHA-256 hash. The workflow ID is in the editor's URL (`/workflows/<id>`).

Code: `src/lib/auth/` (passwords, sessions, resets, mail, config, API keys), `src/proxy.ts` (an optimistic cookie check that redirects to `/login`), `route()` / `keyRoute()` / `publicRoute()` in `src/lib/api.ts` (the real check for API routes; `keyRoute` also takes API keys), `requireUser()` in `src/lib/auth/dal.ts` (pages), and `src/app/api/auth/`.

## Node types

| Category | Nodes |
|---|---|
| Core | Trigger (manual / webhook / cron / new feed items / email received), Template, Code (sandboxed JS via QuickJS), Output |
| AI | LLM (prompt, optional JSON parsing, optional memory), Agent (`createAgent` tool loop), Extract (structured output from a JSON Schema) |
| Logic | Condition (compare / JS expression / LLM yes-no), Set variable, Merge (wait for all / any) |
| Flow | Switch (one branch per case, matched by value, regex or an LLM), For each (run a workflow per list item, a few at a time), Run workflow, Approval (pause until someone approves), Delay (up to 30 days; over 10 minutes the run pauses) |
| Integrations | HTTP Request, Web search, Read web page, Send email, Chat message (Slack, Discord, Teams, any webhook) |
| Memory & RAG | Retrieve (knowledge base search), Data store (values that last between runs), Clear memory |

**Agent tools:** calculator, HTTP request (with an optional host allowlist), sandboxed JavaScript, knowledge base search, current time, web search, read a web page, send email (to allowed recipients only), data store get / set / list, **ask a person** (`ask_human`: the run pauses until someone answers, see [Pausing](#pausing-approvals-questions-and-long-waits)), and **calling other workflows** (each selected workflow becomes a tool).

**Every node** (except the trigger) has **On error**: fail the run, continue with `{ error }` as the output, or go to an extra `error` output. Most nodes also have **Retries** (0–5, with a delay that doubles each time). Workflows saved with the older *Continue on error* switch keep working.

**Templating** in any config field: `{{input.text}}`, `{{prev}}` / `{{prev.text}}` (the output of the node that fired this one), `{{nodes.<id>.field}}`, `{{vars.name}}`, `{{run.sessionId}}`.

## Triggers

- **Manual**: the editor's Run button (which runs the draft, see [Drafts, publishing and versions](#drafts-publishing-and-versions)), or `POST /api/workflows/:id/run` with `{ "input": {...}, "sessionId": "abc", "wait": true }`, which runs the published version. Scripts authenticate with an [API key](#api-keys).
- **Webhook**: `POST /api/hooks/:workflowId?wait=true&session=abc`. If the trigger has a secret, send it in the `x-webhook-secret` header.
- **Cron**: a node-cron expression, scheduled when the server boots (`src/instrumentation.ts`) and rescheduled whenever a workflow is published or switched on or off.
- **New feed items**: an RSS, Atom or JSON URL, checked on a cron schedule. Each new item starts one run with `{ item }`, oldest first, at most 25 per check. The first check of a URL only records what's already there, so turning the trigger on doesn't start a flood of runs. Items are remembered for 90 days.
- **Email received**: reads one of the email accounts in **Settings → Integrations** (picked in the trigger; with a single account it's used by default) on a cron schedule. Each new unread message that passes the optional from / subject filters starts one run with `{ from, to, subject, text, html, date, messageId }` and is then marked read.

## Drafts, publishing and versions

Editing a workflow doesn't change what runs. The editor saves your changes to a **draft** as you work. Triggers, webhooks, the run API and other workflows keep running the **published version** until you click **Publish**.

- **Status:** the editor's header shows **live · v12** when the canvas matches the published version, or **draft · v12 is live** when there are unpublished changes. On the agent page, workflows with unpublished changes have a **draft** badge.
- **Testing a draft:** the editor's **Run draft** button runs what's on the canvas. These runs show `draft` in the run history and keep a copy of the graph they ran, because a draft isn't stored anywhere else. Every other run shows the version it used, such as `v12`.
- **Publishing:** **Publish** lists what changed since the live version (steps added, removed or changed, and which settings changed) and takes an optional note. A draft with errors can't be published. Runs already going keep the version they started on.
- **Version history:** **Versions** lists every published version with its note, who published it, what changed and how many runs used it. **Compare with canvas** shows how a version differs from what you're editing. **Restore to draft** copies a version into the draft, and it goes live when you publish. **Discard unpublished changes** goes back to the live version.
- **What's versioned:** only the graph: steps, their settings, connections and layout. Name, description, **Enabled**, recursion limit, tracing and audit apply as soon as they're saved, so turning a workflow off stops its triggers at once.
- **Editing at the same time:** each save names the revision of the draft it's based on. If someone else saved first, in another tab or browser, the save is refused and autosave stops. A banner then offers **Load saved version** (your edits are lost) or **Keep mine** (theirs are replaced). The browser also warns before you leave the page with unsaved edits.
- **Upgrading:** each existing workflow's current graph becomes its first kept version. The version number used to go up on every save without keeping the graph, so the history starts at the current number.

API (API keys can only run the published version):

- `PUT /api/workflows/:id` with `{ "graph": {...}, "baseRevision": 3 }` saves the draft. If the draft has changed since revision 3, it answers `409` with `details.code` set to `"stale_draft"` and the current revision.
- `POST /api/workflows/:id/publish` with `{ "baseRevision": 3, "note": "…" }` publishes the draft. `DELETE /api/workflows/:id/draft?baseRevision=3` discards it.
- `GET /api/workflows/:id/versions` lists versions. `GET /api/workflows/:id/versions/:v` returns one with its graph. `POST /api/workflows/:id/versions/:v/restore` with `{ "baseRevision": 3 }` copies it into the draft.
- `POST /api/workflows/:id/run` with `"draft": true` runs the draft (signed-in users only).

Code: `src/lib/repo.ts` (drafts and versions), `src/engine/diff.ts` (comparing graphs, shared by the server and the editor), `src/components/editor/Versions.tsx`. The `workflows.graph` column always holds the published graph, so the code that runs workflows never reads a draft.

## Pausing: approvals, questions and long waits

A run can stop and pick up later (a LangGraph `interrupt`). It has the status `waiting` meanwhile. Its state is in `data/checkpoints.db`, so it survives restarts, and it resumes from the graph it started with even if the workflow is edited or a new version is published meanwhile. Steps before the pause don't run again, and the paused step keeps its row, tokens and cost.

- **Approval** node: shows its message on the run page, in the editor's run console and on the **Approvals** page (with a count in the side bar). Approve or reject it, with an optional comment, and the run continues down `approved` or `rejected` with `{ approved, comment, by }`. **Reject after (hours)** rejects automatically.
- **Ask a person** agent tool (`ask_human`): the agent asks a question, the run pauses, and the question shows on the Approvals page with an answer box. The agent continues with the answer, and can ask again. With **Question timeout** set, the agent is told no one answered.
- **Delay** over 10 minutes (up to 30 days): the run pauses and the scheduler wakes it when the time comes.
- **Sub-workflows** pause too: when a workflow called by **Run workflow** or **For each** pauses, the caller waits for it and continues with its output when it finishes. For each keeps the items that already finished. Cancelling a run cancels the sub-runs it waits for. Workflows an agent calls as a tool can't pause (an agent can't wait), so those steps fail with a message saying so.
- Parallel branches can pause at once; the run continues when everything it waits for is ready. A sweep runs every minute for timeouts and due delays.
- **Email these people** (Approval) and **Email questions to** (agent) send each recipient a **one-time link** to `/approve/<token>`, where they decide or answer without signing in. Opening the link never decides anything: the page has the buttons. Only a hash of the token is stored, and a link stops working once used, when the approval is decided, or when it times out (7 days without a timeout).
- API: `GET /api/approvals?status=pending`, `POST /api/approvals/:id` with `{ "decision": "approve" | "reject", "comment": "…" }`, or `{ "answer": "…" }` for a question.

## Data store

**Data store** nodes keep small values between runs: counters, the last id you processed, or whether you've seen something before (**Seen before?** records the key and returns `{ seen }` in one step). Values are shared by every workflow of the agent, or kept to one workflow, and can expire. Agents get the same with the **Data store** tool (`store_get`, `store_set`, `store_list`). See and delete stored values on the agent's **Stored data** tab.

## Integrations

**Settings → Integrations** holds:

- **Web search** for the Web search node and tool: Tavily or Brave Search (API key, or the `SEARCH_API_KEY` env var), or a self-hosted SearXNG instance (its URL, with the JSON format enabled). **Test search** runs one query with the values in the form, saved or not.
- **Email accounts (IMAP)** for *Email received* triggers, managed by admins. Add as many as you need; each trigger picks one. **Test connection** logs in and opens the inbox. Passwords are stored in `data/app.db` and never sent back to the browser.

**Send email** (node and tool) uses the SMTP settings in Settings → Users & sign-in, and fails the step when SMTP isn't set up. **Read web page** turns HTML into text (scripts, navigation and footers removed, links kept as `text (url)`). It refuses private and local addresses, including after redirects, unless the host is in the allowed hosts list. **Chat message** only posts to the service's own webhook hosts over https (Slack, Discord, Teams), refuses private and local addresses for *Other*, and doesn't follow redirects.

## Observability: tokens, cost, traces and audit

**Always on.** Every step records its input, cache-read, cache-write and output tokens, its number of LLM calls, the models it called, and its cost in USD. The run totals these, sub-workflow runs included: a step that calls another workflow is charged for it. The editor shows the cost on each node and in the console, the history lists tokens and cost per run, and **Workflow settings → Observability** shows the last 30 days (runs, failures, cost, tokens, average duration).

**Pricing.** Each call is priced when it finishes, so a later price change doesn't rewrite past runs. Claude models have built-in list prices, and Ollama models are free. Set or override any model's price (USD per million tokens, cache prices optional) by clicking the price next to the model in **Settings → Models & providers**. Calls to a model with no price still count tokens, and their cost shows as "no price", or with a `+` when it's partial.

Two switches in **Workflow settings → Observability** apply to new runs:

- **Record traces** saves every LLM call (prompt messages, tools offered, response, stop reason, latency, time to first token, tokens, cost), every tool call (input, output, errors) and every sub-workflow run (linked to the tool call that started it). The run page shows them as a timeline waterfall with a details pane. Prompts and responses are stored in `data/app.db`, so leave this off for workflows whose data shouldn't be kept.
- **Audit log** records who started the run (user, API key, webhook or cron, with IP and user agent), the workflow version, and a snapshot of the graph that ran. It also keeps an append-only log of the run: run, step, LLM, tool and sub-run events, with SHA-256 digests of inputs and outputs. Each event's hash covers the one before it, and the last hash is stored on the run, so an edited, reordered or deleted event is detected. The run page's **Audit log** tab verifies the chain and exports it as JSON (`GET /api/runs/:id/audit?download=1`).

Without the audit log, runs still record who started them, but not their IP or user agent.

**Runs page.** **Runs** in the side bar lists every workflow's runs, newest first. Tabs filter by status and show how many runs each has. You can also filter by agent, workflow, trigger and period (24 hours, 7 days, 30 days), and search by run id, workflow name or error text. Sub-runs (started by Run workflow, For each or an agent's tool) show under the run that started them, unless **Sub-runs** is on. Filters are kept in the URL, so a filtered view can be bookmarked or shared, and the list refreshes itself while runs are going.

**Re-run and retry.** A finished run's page has **Re-run**: a new run with the same input and session, on the current published version (a draft run re-runs the current draft). A failed run also has **Retry from failed step**: the same run continues from the step that failed. Steps that had finished aren't run again, so you don't pay for their LLM calls twice, and the run's steps, tokens and cost add up across both attempts.

- **On the run page,** retry uses the version the run used. It's for errors that go away by themselves, such as a rate limit or a server that was down.
- **In the editor's console,** retry uses what's on the canvas, so you can fix the failing step's settings and continue. This works as long as the steps and connections are the same as when the run started. If they changed, re-run instead.
- **Retry isn't offered** for sub-runs (retry the run that started them, which starts that step again), or for runs that failed before this feature existed. The run page says why.
- **How it works:** every run is checkpointed in `data/checkpoints.db` while it runs. A failed top-level run keeps its checkpoint, so it can be retried; every other run's checkpoint is removed when it finishes. Checkpoints of failed runs aren't cleaned up yet, so a workflow that fails often makes the file grow.
- **A parallel branch** that was still going when another branch failed finishes in the background, but its result isn't kept, so a retry runs it again.

API: `GET /api/runs/:id` returns the run with its `steps`, `spans`, sub-workflow `children` and `parent`; `GET /api/workflows/:id/usage?days=30` returns totals. `POST /api/runs/:id/rerun` returns the new run's `runId`. `POST /api/runs/:id/retry` continues the run, with `{ "from": "editor" }` to use the editor's graph (signed-in users only); it answers `409` with the reason when the run can't be retried, and `GET /api/runs/:id` includes `retry: { ok, reason }`. `GET /api/runs` lists runs across workflows with the same filters as the page (`status`, `trigger`, `agent`, `workflow`, `period`, `q`, `sub=1`), 50 at a time, plus `counts` per status; pass the returned `nextCursor` as `cursor` for the next page. It's for signed-in users only. Code: `src/engine/trace.ts` (a LangChain callback handler that attributes calls to steps through `wf_run` / `wf_step` metadata), `src/engine/audit.ts`, and `src/lib/llm/pricing.ts`.

## Memory & RAG

- LLM and Agent nodes with **Conversation memory** turned on store their messages in the LangGraph `SqliteSaver`. Each thread is keyed `agentId:sessionId:memoryKey`, and nodes that share a memory key share history. You can view and clear sessions on the agent's page.
- **Knowledge bases**: documents are split with `RecursiveCharacterTextSplitter`, embedded, and stored in SQLite. Embeddings come from the built-in `lexical-v1` embedder (no API key or download; keyword matching that tolerates plurals and typos), from any OpenAI-compatible API, or from Ollama. Anthropic and Groq have no embeddings API. OpenAI-compatible embeddings can use their own key and base URL (Settings → Embeddings), so chat can run on Groq while embeddings go elsewhere. Each knowledge base can switch provider later, and its chunks are re-embedded. Search runs through `SqliteVectorStore`, a LangChain `VectorStore` that does brute-force cosine similarity.

## MCP tools

Add Model Context Protocol servers on the **MCP** page, either by command (stdio, e.g. `npx -y @modelcontextprotocol/server-filesystem ~/notes`) or by URL (Streamable HTTP, falling back to SSE). You can also paste the `mcpServers` JSON from Claude Desktop, Claude Code, or Cursor. Only admins can add, edit, import or sign in to servers. Anyone can then tick a server in an Agent node's **MCP servers** field. Each of its tools becomes available as `<server>_<tool>`, and the optional **Only these MCP tools** field narrows the list.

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
- **Live and undoable:** changes appear on the canvas as they happen and save automatically to the draft, so nothing goes live until you publish. **Undo changes** / **Redo changes** reverts or reapplies a whole turn.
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
  diff.ts         what changed between two graphs (publish dialog, version history)
  approvals.ts    deciding, listing and expiring approvals and questions (resume lives in run.ts)
  waits.ts        what a paused run waits for (approval, question, sub-run, timer)
  tools/          LangChain tools for the Agent node
src/lib/          db access, settings, providers, checkpointer, RAG, scheduler, sandbox,
                  kv.ts (data store), web.ts (fetch + search), feed.ts, triggers.ts (feed / email), email.ts,
                  emailAccounts.ts (IMAP accounts), approvalLinks.ts (one-time email links)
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
- Every page and API route needs a sign-in (see [Authentication](#authentication)). Only admins can add, change or sign in to MCP servers, because stdio servers run commands on the host; members can use existing servers in Agent nodes. If you open the app beyond localhost, serve it over HTTPS and set **App URL**.

---

<p align="center">
  <img src="src/app/icon.svg" alt="" width="28"><br>
  <b>Nexora</b>: draw it, run it, know what it cost.
</p>
