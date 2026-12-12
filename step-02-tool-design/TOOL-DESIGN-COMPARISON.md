# Tool Design Comparison: Bad (`do_note`) vs. Good (`list_notes`, `get_note`, `create_note`, `delete_note`)

Step 02 compares a deliberately bad tool definition ([`src/bad-tool-example.ts`](src/bad-tool-example.ts)) with the production Stockroom notes toolset ([`src/index.ts`](src/index.ts)).

| Dimension | Bad: `do_note` | Good: `list_notes`, `get_note`, `create_note`, `delete_note` | Why the good version wins |
| --- | --- | --- | --- |
| **Tool names** | `do_note` | `list_notes`, `get_note`, `create_note`, `delete_note` | Clients like `claude.ai` search tool names and descriptions against the user's request. Verb-noun names match what users actually ask ("list", "create", "delete"). |
| **Granularity** | One overloaded tool with `action: string` | One tool per action | Splitting reads from writes lets the host distinguish harmless lookups from permanent deletes. |
| **Descriptions** | None | Clear contract: what it does, what it returns, and when to use a sibling tool | Models never read server source code. Specific descriptions prevent wrong-tool calls and clarify disambiguation (e.g., `get_note` points to `list_notes` when the ID is unknown). |
| **Input schemas** | `action: z.string()`, `data: z.any()` | Tight Zod 4 schemas with `.trim()`, `.min()`, `.max()`, regex for IDs, `z.enum(...)` for `category`, and `.describe()` on every field | Bad inputs are rejected at the boundary with clear validation messages before reaching KV. |
| **Output shape** | Plain `"ok"` or raw JSON text | `outputSchema` + `structuredContent` alongside a human-readable summary and `untrustedDataNotice` | Callers and future widgets get typed fields (like the new note `id` and `nextCursor`), while the model gets concise text. `list_notes` returns summaries + cursor instead of dumping full note bodies into context. |
| **Annotations** | None (host assumes worst case) | `readOnlyHint: true` on `list_notes`/`get_note`; `destructiveHint: true` on `delete_note` | Hosts can auto-approve safe read tools and prompt the user for confirmation before calling `delete_note`. |
| **Errors** | Throws `new Error("ERR_404")` / `"bad action"` | Returns `{ isError: true, content: [...] }` telling the model what went wrong and what to call next (`list_notes`) | Opaque exceptions force the model to guess or claim the server is broken; recoverable errors let the model self-correct in the next turn. |
| **State & storage** | Hard-coded fallback key `"temp"` with no structure | Workers KV (`NOTES` binding) with `note:<id>` keys and summary metadata | Any Worker isolate can read and write notes consistently across deployments and requests (unlike module-level memory). |
