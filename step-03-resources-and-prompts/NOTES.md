Live MCP URL:  https://learn-mcp-step-03.0310muhammadhamza356.workers.dev/mcp

# Step 03 Notes: Resources and Prompts — The Other Two MCP Primitives

**Done when:** `learn-mcp-step-03` keeps all four KV notes tools, exposes every saved note as a `note://{id}` resource (`resources/list`, `resources/read`, and `notifications/resources/list_changed` on create/delete), offers the `summarize_notes` prompt with an optional `tag` argument, passes all Vitest tests in the Workers runtime, is deployed to Cloudflare Workers, and is tested in Claude, ChatGPT, or the MCP Inspector.

## What was built

- `src/index.ts` — Stateless MCP server (`learn-mcp-step-03`) using `createMcpHandler` (`agents/mcp/server`) and `McpServer` (`@modelcontextprotocol/server` v2):
  - **Tools (model-controlled):** `list_notes`, `get_note`, `create_note`, `delete_note` backed by Workers KV (`NOTES`).
  - **Resources (application/user-controlled):** `note://{id}` `ResourceTemplate` listing all saved notes (`resources/list`), returning note text with `UNTRUSTED_DATA_NOTICE` (`resources/read`), supporting `id` completion, and throwing `ResourceNotFoundError` for invalid or missing IDs.
  - **List-changed notifications:** Advertises `capabilities.resources.listChanged: true` and calls `mcpHandler.notify.resourcesChanged()` whenever `create_note` or `delete_note` modifies KV.
  - **Prompt (user-controlled):** `summarize_notes` with optional `tag` string argument, returning user messages that direct the model to read any attached `note://{id}` resources as well as `list_notes` / `get_note` while treating note content as untrusted data.
- `test/mcp.test.ts` — 6 Vitest tests in the Workers runtime covering `server/discover`, tool annotations, `note://{id}` template + `resources/list` + `resources/read`, live `subscriptions/listen` SSE notifications on create/delete, `summarize_notes` prompt listing/expansion, and health check/error handling.

## Why notifications only reach open streams on the same handler (and why that is fine here)

- `createMcpHandler` creates an in-process `InMemoryServerEventBus` by default. Calling `mcpHandler.notify.resourcesChanged()` publishes `notifications/resources/list_changed` only to clients that hold an open `subscriptions/listen` SSE stream on **that exact handler instance**.
- In production Cloudflare Workers, another request (`create_note`) may hit a different Worker isolate, and `workerd` itself isolates stream I/O per request (`Cannot perform I/O on behalf of a different request` if one Worker HTTP request tries to write directly to another request's `ReadableStream` without a Durable Object).
- That is fine for Step 03 because `notify.resourcesChanged()` is a safe no-op when no stream can be written, `resources/list` reads directly from shared Workers KV on refresh, and durable cross-request push delivery is handled later with Durable Objects (Step 11+).

## Watching `subscriptions/listen` and `create_note` locally (`npm run dev`)

Start the local server (`npm run dev` in `step-03-resources-and-prompts/`), then run these two commands in separate terminals:

**Terminal 1 — Open a `subscriptions/listen` SSE stream (keep it running):**

```bash
curl -N -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "MCP-Method: subscriptions/listen" \
  -d '{
    "jsonrpc": "2.0",
    "id": "listen-1",
    "method": "subscriptions/listen",
    "params": {
      "notifications": { "resourcesListChanged": true },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { "name": "curl", "version": "1.0.0" }
      }
    }
  }'
```

**Terminal 2 — Create a note while Terminal 1 is open:**

```bash
curl -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "MCP-Method: tools/call" \
  -H "MCP-Name: create_note" \
  -d '{
    "jsonrpc": "2.0",
    "id": "call-1",
    "method": "tools/call",
    "params": {
      "name": "create_note",
      "arguments": {
        "account": "Karachi Foods",
        "title": "Stream test note",
        "body": "Testing resources/list_changed over subscriptions/listen.",
        "category": "call"
      },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { "name": "curl", "version": "1.0.0" }
      }
    }
  }'
```

Terminal 1 prints `notifications/subscriptions/acknowledged` immediately when the stream opens (note: in `workerd`, cross-request stream writes from Terminal 2's request into Terminal 1's stream are blocked by the Workers single-request I/O boundary until Durable Objects are added in Step 11, so `resources/list` refresh remains the fallback).

## Why MCP prompts are rarely used today vs. Skills over MCP (Step 10)

- **Who picks it:** An MCP **prompt** is **user-controlled** — a person must know it exists and pick it from a slash menu or prompt picker, then fill in its arguments manually. A **skill** served over MCP (`skill://` resource, Step 10) can be discovered and loaded by the **model** whenever the user's request matches the task, without the user remembering a command name.
- **When it loads:** Prompts only inject their template when explicitly triggered by the user at the start of a turn. Skills carry compact metadata up front and load their full procedure on demand (`resources/read` on `skill://...`) when the model actually needs that workflow.
- **Cross-client reliability:** Few MCP clients surface server prompts consistently in their UI, whereas skills are standard instructions + `skill://` resources paired with tools, working cleanly across clients and leaving the server focused on tools, data, and governance.

## Primitive audit: Tool, Resource, or Prompt?

| Feature | Primitive | Who controls it | Why it belongs here (or if it should move) |
| --- | --- | --- | --- |
| `create_note`, `delete_note` | **Tool** | Model (with host confirmation on delete) | Side effects (writing/deleting KV records) and structured validation belong in tools with annotations. |
| `list_notes`, `get_note` | **Tool** | Model | Needed so the model can look up notes dynamically during conversation and as a portable fallback across clients that do not expose resources in UI. |
| `note://{id}` | **Resource template** | Host app / User | Read-only reference data at a stable URI that a rep can intentionally attach to a chat (also prepares the pattern for `ui://` and `skill://` resources). |
| `summarize_notes` | **Prompt** | User | One repeatable manager workflow with an optional `tag` argument; stays small here and in Step 10 this reusable procedure pattern moves to a **Skill over MCP** (`skill://`). |

## Testing in claude.ai, Claude Desktop, ChatGPT, and MCP Inspector

1. **Create Step 03 KV namespace & deploy:**
   - `npx wrangler kv namespace create learn-mcp-step-03-notes --binding NOTES --update-config`
   - `npm run deploy`
   - Paste the live `https://learn-mcp-step-03.<subdomain>.workers.dev/mcp` URL at line 1 of this file.
2. **Claude (`claude.ai` / Claude Desktop):**
   - Add your Step 03 `/mcp` URL as a custom connector.
   - Attach a note resource from the `+` / connector attach menu (if shown in your client build) and trigger `summarize_notes` from the `/` prompt menu or ask Claude to summarize notes.
3. **ChatGPT (custom MCP server):**
   - Connect the Step 03 `/mcp` URL as a custom MCP server. Note in this section whether ChatGPT currently surfaces resources/prompts in its UI (tools remain available as the portable path).
4. **MCP Inspector (to inspect Resources & Prompts directly):**
   - Run `npx @modelcontextprotocol/inspector` → connect via **Streamable HTTP** to `http://localhost:8787/mcp` (or your live `/mcp` URL).
   - Check the **Resources** tab (`List Resources`, `List Templates`, click a `note://...` resource to read it) and the **Prompts** tab (`List Prompts`, run `summarize_notes` with `tag: "pricing"`).

## Practice questions (fill in on your own before opening Answers)

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... -->

## Reflection (fill in in your own words)

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
