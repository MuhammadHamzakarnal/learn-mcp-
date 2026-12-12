Live MCP URL: https://learn-mcp-step-02.0310muhammadhamza356.workers.dev/mcp

# Step 02 Notes: Designing Good Tools

**Done when:** `learn-mcp-step-02` exposes `list_notes`, `get_note`, `create_note`, and `delete_note` backed by Workers KV (`NOTES`) at `/mcp`, passes all Vitest tests in the Workers runtime, is deployed to Cloudflare Workers, and picks the right notes tool in Claude and ChatGPT.

## What was built

- `src/index.ts` — Stateless MCP server (`learn-mcp-step-02`) built with `createMcpHandler` (`agents/mcp/server`) and `McpServer` (`@modelcontextprotocol/server` v2), storing Stockroom account notes in Cloudflare Workers KV (`NOTES` binding):
  - `list_notes` (`readOnlyHint: true`) — paginated summaries (ID, account, title, category, timestamp) with optional `category` filter and `cursor`, omitting full note bodies to keep the model's context lean.
  - `get_note` (`readOnlyHint: true`) — fetches the full text of one note by ID, or returns a recoverable `isError: true` message pointing to `list_notes`.
  - `create_note` (`readOnlyHint: false`, `destructiveHint: false`) — validates `account`, `title`, `body`, and `category` (`call` | `follow_up` | `pricing` | `general`) via Zod 4 and saves the note + summary metadata to KV.
  - `delete_note` (`destructiveHint: true`, `readOnlyHint: false`) — deletes one note by ID, returning a recoverable `isError: true` error if missing.
- `src/bad-tool-example.ts` & `TOOL-DESIGN-COMPARISON.md` — Deliberately badly designed `do_note` example compared side-by-side against the production notes toolset.
- `test/mcp.test.ts` — 5 Vitest integration tests in the Workers runtime covering tool annotations, KV CRUD + summary vs. full-body separation, concurrent writes + cursor pagination, recoverable errors, and `/` + `404` routes.

## Why Workers KV instead of Worker memory (and how annotations help)

- **Stateless Workers vs. memory:** Cloudflare runs multiple Worker isolates across requests and regions. Any `Map` or array in module scope vanishes on isolate eviction or misses writes handled by another copy. Storing notes in Workers KV (`NOTES`) lets every Worker copy read and write shared state (with eventual consistency up to ~60s across regions, which fits account notes).
- **Annotations in Claude and ChatGPT:** `readOnlyHint: true` tells the host the tool has no side effects so it can safely auto-approve reads (`list_notes`, `get_note`). `destructiveHint: true` on `delete_note` warns the host that the call permanently removes data so it can prompt the user for confirmation.
- **Untrusted data notice:** Both `list_notes` and `get_note` label returned note contents as user-entered data (`untrustedDataNotice`) rather than instructions, limiting prompt-injection impact from outsider-written notes.

## Five realistic prompts to test tool selection (without naming tools)

Try these in Claude and ChatGPT after connecting `https://learn-mcp-step-02.0310muhammadhamza356.workers.dev/mcp`:

1. *"Log a pricing note for Karachi Foods: Ali asked for the Q4 wholesale price list by Friday."* → should call `create_note` (with `category: "pricing"`).
2. *"Save a quick call note for Lahore Traders — spoke with Sara about next week's restock order."* → should call `create_note` (with `category: "call"`).
3. *"What customer notes do we have saved right now?"* → should call `list_notes`.
4. *"Show me the full details of that Karachi Foods pricing note."* → should call `list_notes` (if it doesn't have the ID yet) and then `get_note`.
5. *"Remove the test note we saved for Lahore Traders."* → should call `delete_note` (and the host should ask for confirmation because `destructiveHint: true`).

*If a tool isn't picked:* clients like `claude.ai` search tool names and the opening words of descriptions against the user's words—include user-facing nouns/verbs like "customer account note", "log", "save", "show", or "remove" in the first sentence of the tool description.

## Commands

Run from `step-02-tool-design/`:

```bash
npm install                                                        # install dependencies
npx wrangler kv namespace create notes --binding NOTES --update-config  # create KV namespace (already configured in wrangler.jsonc)
npm run typecheck                                                  # generate Worker types + run TypeScript 7 check
npm test                                                           # run Vitest tests in the Workers runtime
npm run dev                                                        # local server at http://localhost:8787/mcp
npm run deploy                                                     # deploy to Cloudflare Workers
```

## Production deployment & cross-client verification

- **Live Worker URL:** `https://learn-mcp-step-02.0310muhammadhamza356.workers.dev` (`GET /` returns `{"name":"learn-mcp-step-02","status":"ok","mcpEndpoint":"/mcp"}`)
- **Live MCP Endpoint:** `https://learn-mcp-step-02.0310muhammadhamza356.workers.dev/mcp`
- **Claude (`claude.ai`):** Connected as a custom connector (`claude_mcp.png`, showing Claude grouping `get_note, list_notes` under Read-only tools and `create_note, delete_note` under Write/delete tools) and verified calling `create_note` and `get_note` (`claude.png`).
- **ChatGPT:** Connected as a custom MCP server (`gpt_mcp.png`, plugin `hack_step02`) and verified calling `create_note` (`chatgpt.png`).

## Practice questions (fill in on your own before opening Answers)

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... -->

## Reflection (fill in in your own words)

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
