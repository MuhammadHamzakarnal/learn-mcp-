import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

/**
 * Sends a single MCP JSON-RPC request to the Worker's `/mcp` endpoint
 * using the 2026-07-28 per-request envelope.
 */
async function callMcp(
  method: string,
  params: Record<string, unknown> = {},
  id: number | string = 1,
): Promise<JsonRpcResponse> {
  const headers: Record<string, string> = {
    host: "localhost",
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  };

  if (method === "tools/call" && typeof params.name === "string") {
    headers["mcp-name"] = params.name;
  }

  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": {
            name: "vitest",
            version: "1.0.0",
          },
        },
      },
    }),
  });

  if (response.status !== 200) {
    const errorBody = await response.text();
    throw new Error(`HTTP ${response.status} from /mcp: ${errorBody}`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as JsonRpcResponse;
  }

  if (contentType.includes("text/event-stream")) {
    const bodyText = await response.text();
    const dataLines = bodyText
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0);

    for (const line of dataLines) {
      const parsed = JSON.parse(line) as JsonRpcResponse;
      if ("result" in parsed || "error" in parsed) {
        return parsed;
      }
    }
    throw new Error(`No JSON-RPC result found in SSE stream:\n${bodyText}`);
  }

  throw new Error(`Unexpected content-type: ${contentType}`);
}

describe("learn-mcp-step-02 notes MCP server", () => {
  it("lists all four notes tools with expected safety annotations", async () => {
    const payload = await callMcp("tools/list");
    expect(payload.error).toBeUndefined();

    const tools = (payload.result?.tools ?? []) as Array<{
      name: string;
      description?: string;
      annotations?: Record<string, boolean>;
    }>;

    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(Array.from(byName.keys())).toEqual(
      expect.arrayContaining(["list_notes", "get_note", "create_note", "delete_note"]),
    );

    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("create_note")?.annotations?.destructiveHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
    expect(byName.get("delete_note")?.annotations?.readOnlyHint).toBe(false);
  });

  it("creates, lists summaries, fetches full text, and deletes a note in KV", async () => {
    const created = await callMcp("tools/call", {
      name: "create_note",
      arguments: {
        account: "Karachi Foods",
        title: "Price list follow-up",
        body: "Called Ali at Karachi Foods; wants the updated Q4 price list on Friday.",
        category: "pricing",
      },
    });

    const createdResult = created.result as {
      isError?: boolean;
      structuredContent: {
        note: {
          id: string;
          account: string;
          title: string;
          body: string;
          category: string;
          createdAt: string;
        };
      };
    };
    expect(createdResult.isError).not.toBe(true);
    const noteId = createdResult.structuredContent.note.id;
    expect(noteId).toMatch(/^note_/);

    const listed = await callMcp("tools/call", {
      name: "list_notes",
      arguments: { category: "pricing", limit: 10 },
    });
    const listedResult = listed.result as {
      structuredContent: {
        notes: Array<Record<string, unknown>>;
        untrustedDataNotice: string;
      };
    };
    const match = listedResult.structuredContent.notes.find((item) => item.id === noteId);
    expect(match).toBeDefined();
    expect(match?.account).toBe("Karachi Foods");
    // Summaries omit the full note body to keep context small.
    expect(match?.body).toBeUndefined();
    expect(listedResult.structuredContent.untrustedDataNotice).toContain("user-entered data");

    const fetched = await callMcp("tools/call", {
      name: "get_note",
      arguments: { id: noteId },
    });
    const fetchedResult = fetched.result as {
      structuredContent: {
        note: { id: string; body: string };
        untrustedDataNotice: string;
      };
    };
    expect(fetchedResult.structuredContent.note.body).toContain("Karachi Foods");

    const deleted = await callMcp("tools/call", {
      name: "delete_note",
      arguments: { id: noteId },
    });
    const deletedResult = deleted.result as {
      isError?: boolean;
      structuredContent: { deletedId: string };
    };
    expect(deletedResult.isError).not.toBe(true);
    expect(deletedResult.structuredContent.deletedId).toBe(noteId);

    const missingAfterDelete = await callMcp("tools/call", {
      name: "get_note",
      arguments: { id: noteId },
    });
    const missingResult = missingAfterDelete.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(missingResult.isError).toBe(true);
    expect(missingResult.content[0]?.text).toContain("list_notes");
  });

  it("handles concurrent note creation and paginated listing cleanly", async () => {
    const createdResponses = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        callMcp(
          "tools/call",
          {
            name: "create_note",
            arguments: {
              account: `Distributor ${index + 1}`,
              title: `Call summary ${index + 1}`,
              body: `Discussed restock schedule for Distributor ${index + 1}.`,
              category: "call",
            },
          },
          `create-${index + 1}`,
        ),
      ),
    );

    const createdIds = createdResponses.map((payload) => {
      const result = payload.result as {
        structuredContent: { note: { id: string } };
      };
      return result.structuredContent.note.id;
    });
    expect(new Set(createdIds).size).toBe(6);

    const page1 = await callMcp("tools/call", {
      name: "list_notes",
      arguments: { limit: 3 },
    });
    const page1Result = page1.result as {
      structuredContent: {
        notes: Array<{ id: string }>;
        hasMore: boolean;
        nextCursor?: string;
      };
    };
    expect(page1Result.structuredContent.notes.length).toBe(3);
    expect(page1Result.structuredContent.hasMore).toBe(true);
    expect(page1Result.structuredContent.nextCursor).toBeTruthy();

    const page2 = await callMcp("tools/call", {
      name: "list_notes",
      arguments: { limit: 3, cursor: page1Result.structuredContent.nextCursor },
    });
    const page2Result = page2.result as {
      structuredContent: {
        notes: Array<{ id: string }>;
      };
    };
    expect(page2Result.structuredContent.notes.length).toBe(3);

    const page1Ids = new Set(page1Result.structuredContent.notes.map((n) => n.id));
    for (const item of page2Result.structuredContent.notes) {
      expect(page1Ids.has(item.id)).toBe(false);
    }
  });

  it("returns recoverable errors when deleting or fetching missing notes", async () => {
    const missingGet = await callMcp("tools/call", {
      name: "get_note",
      arguments: { id: "note_does_not_exist" },
    });
    const missingGetResult = missingGet.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(missingGetResult.isError).toBe(true);
    expect(missingGetResult.content[0]?.text).toContain("list_notes");

    const missingDelete = await callMcp("tools/call", {
      name: "delete_note",
      arguments: { id: "note_does_not_exist" },
    });
    const missingDeleteResult = missingDelete.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(missingDeleteResult.isError).toBe(true);
    expect(missingDeleteResult.content[0]?.text).toContain("list_notes");
  });

  it("serves health check at / and returns 404 on unknown routes", async () => {
    const rootResponse = await exports.default.fetch("http://localhost/");
    expect(rootResponse.status).toBe(200);
    const body = (await rootResponse.json()) as { name: string; mcpEndpoint: string };
    expect(body.name).toBe("learn-mcp-step-02");
    expect(body.mcpEndpoint).toBe("/mcp");

    const missingResponse = await exports.default.fetch("http://localhost/unknown");
    expect(missingResponse.status).toBe(404);
  });
});
