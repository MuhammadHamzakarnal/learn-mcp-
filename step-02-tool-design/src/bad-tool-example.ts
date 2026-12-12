import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately poorly designed MCP tool for Step 02 comparison only.
 * Do NOT register this on the production server.
 *
 * Problems demonstrated here:
 * 1. Vague name (`do_note`) gives clients and tool-search no clue what action it performs.
 * 2. Missing description leaves the model guessing when to call it vs. other tools.
 * 3. Loose schema (`action: z.string()`, `data: z.any()`) lets invalid arguments through at call time.
 * 4. Combines read and write/delete operations into one tool, preventing safe readOnlyHint/destructiveHint annotations.
 * 5. No `outputSchema` or `structuredContent`, and throws opaque Errors instead of recoverable `isError` responses.
 */
export function registerBadToolExample(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "do_note",
    {
      inputSchema: z.object({
        action: z.string(),
        id: z.string().optional(),
        data: z.any().optional(),
      }),
    },
    async ({ action, id, data }) => {
      if (action === "get") {
        const raw = await kv.get(`note:${id ?? ""}`);
        if (!raw) {
          throw new Error("ERR_404");
        }
        return { content: [{ type: "text", text: raw }] };
      }

      if (action === "save") {
        const noteId = id ?? "temp";
        await kv.put(`note:${noteId}`, JSON.stringify(data ?? {}));
        return { content: [{ type: "text", text: "ok" }] };
      }

      throw new Error("bad action");
    },
  );
}
