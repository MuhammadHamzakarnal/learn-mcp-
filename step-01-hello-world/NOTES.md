Live MCP URL: https://learn-mcp-step-01.0310muhammadhamza356.workers.dev/mcp

# Step 01 Notes: Minimal Remote MCP Server

**Done when:** The remote MCP server `learn-mcp-step-01` exposes `greet` and `get_time` at `/mcp`, passes all Vitest tests in the Workers runtime (including 20 concurrent `greet` calls), is deployed to Cloudflare Workers, and works in both Claude and ChatGPT.

## What was built

- `src/index.ts` — Creates a stateless `createMcpHandler` (from `agents/mcp/server`) once at module level for `/mcp`, and builds a fresh `McpServer` (`@modelcontextprotocol/server` v2) per request inside `createServer()`. Exposes two tools with Zod 4 `inputSchema` and `outputSchema`, annotations (`readOnlyHint`, `destructiveHint`), and `structuredContent`:
  - `greet` — takes a required `name` string and returns a welcome greeting.
  - `get_time` — takes an optional IANA `timezone` (default `UTC`) and returns the current formatted time and ISO timestamp, or a recoverable `isError: true` message for unknown timezones.
- `wrangler.jsonc` — Configures Worker `learn-mcp-step-01` with `compatibility_date: "2026-12-12"` (UTC) and no `nodejs_compat` flag.
- `tsconfig.json` — Uses TypeScript 7 (`noEmit`, `strict`, `moduleResolution: "bundler"`, `isolatedModules`) with `./worker-configuration.d.ts` and `node` types.
- `vitest.config.ts` & `test/mcp.test.ts` — Runs 5 integration tests in the Workers runtime via `@cloudflare/vitest-plugin`, including 20 concurrent `tools/call` requests to `greet` to prove zero cross-request state leakage.

## Why `McpServer` must be created inside the factory (not at module level)

A Cloudflare Worker isolate handles many concurrent requests. If a single `McpServer` instance were created once at module scope, concurrent requests would share the same server/transport instance — `createMcpHandler` rejects reusing an already-serving instance (`assertNotServing`), and any per-request transport or context state would risk colliding or leaking across callers. Creating `createMcpHandler` once at module level while constructing a new `McpServer` per request keeps every call isolated and stateless.

## Commands

Run from `step-01-hello-world/`:

```bash
npm install          # install dependencies
npm run typecheck    # generate Worker types (wrangler types) + TypeScript check (tsc)
npm test             # run Vitest tests in the Workers runtime
npm run dev          # start local dev server at http://localhost:8787/mcp
npm run deploy       # deploy to Cloudflare Workers (prints your live *.workers.dev URL)
```

## Testing locally with MCP Inspector

1. Start the local server in one terminal: `npm run dev`
2. In another terminal, launch the MCP Inspector: `npx @modelcontextprotocol/inspector`
3. Choose **Streamable HTTP** transport, enter `http://localhost:8787/mcp`, connect, list tools, and test `greet` and `get_time`.

## Production deployment & cross-client verification

- **Live Worker URL:** `https://learn-mcp-step-01.0310muhammadhamza356.workers.dev` (`GET /` returns `{"name":"learn-mcp-step-01","status":"ok","mcpEndpoint":"/mcp"}`)
- **Live MCP Endpoint:** `https://learn-mcp-step-01.0310muhammadhamza356.workers.dev/mcp`
- **Claude (`claude.ai`):** Connected as a custom connector (`claude_mcp.png`, showing read-only tools `get_time` and `greet`) and verified calling `greet` for Stockroom and `get_time` for `Asia/Karachi` (`claude.png`).
- **ChatGPT:** Connected as a custom MCP server/plugin (`gpt_mcp.png`) and verified calling `greet` for Stockroom and Hamza (`chatgpt.png`).

## Practice questions (fill in on your own before opening Answers)

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... -->

## Reflection (fill in in your own words)

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
