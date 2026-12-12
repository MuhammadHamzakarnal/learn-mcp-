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
 * Sends a single MCP JSON-RPC request to the Worker's `/mcp` endpoint.
 * Supports both plain JSON and SSE-framed responses from Streamable HTTP.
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

describe("learn-mcp-step-01 remote MCP server", () => {
  it("lists greet and get_time tools via tools/list", async () => {
    const payload = await callMcp("tools/list");
    expect(payload.error).toBeUndefined();

    const tools = (payload.result?.tools ?? []) as Array<{
      name: string;
      description?: string;
      annotations?: Record<string, boolean>;
    }>;

    const names = tools.map((tool) => tool.name);
    expect(names).toContain("greet");
    expect(names).toContain("get_time");

    const greetTool = tools.find((tool) => tool.name === "greet");
    expect(greetTool?.annotations?.readOnlyHint).toBe(true);
    expect(greetTool?.annotations?.destructiveHint).toBe(false);
  });

  it("handles 20 concurrent greet tool calls without mixing names or state", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `Learner-${index + 1}`);

    const responses = await Promise.all(
      names.map((name, index) =>
        callMcp(
          "tools/call",
          {
            name: "greet",
            arguments: { name },
          },
          `greet-${index + 1}`,
        ),
      ),
    );

    responses.forEach((payload, index) => {
      const expectedName = names[index];
      expect(payload.id).toBe(`greet-${index + 1}`);
      expect(payload.error).toBeUndefined();

      const result = payload.result as {
        isError?: boolean;
        content: Array<{ type: string; text: string }>;
        structuredContent?: { greeting: string; name: string };
      };

      expect(result.isError).not.toBe(true);
      expect(result.content[0]?.text).toContain(expectedName);
      expect(result.structuredContent?.name).toBe(expectedName);
      expect(result.structuredContent?.greeting).toContain(expectedName);
    });
  });

  it("returns current time in UTC by default and in a requested IANA timezone", async () => {
    const utcPayload = await callMcp("tools/call", {
      name: "get_time",
      arguments: {},
    });
    const utcResult = utcPayload.result as {
      isError?: boolean;
      structuredContent?: { timezone: string; iso: string; formatted: string };
    };
    expect(utcResult.isError).not.toBe(true);
    expect(utcResult.structuredContent?.timezone).toBe("UTC");
    expect(utcResult.structuredContent?.iso).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const karachiPayload = await callMcp("tools/call", {
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });
    const karachiResult = karachiPayload.result as {
      isError?: boolean;
      structuredContent?: { timezone: string; formatted: string };
    };
    expect(karachiResult.isError).not.toBe(true);
    expect(karachiResult.structuredContent?.timezone).toBe("Asia/Karachi");
    expect(karachiResult.structuredContent?.formatted.length).toBeGreaterThan(0);
  });

  it("returns a recoverable tool error for an invalid timezone", async () => {
    const payload = await callMcp("tools/call", {
      name: "get_time",
      arguments: { timezone: "Mars/Olympus_Mons" },
    });

    const result = payload.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Unknown IANA timezone");
  });

  it("serves a health check at / and returns 404 for unknown routes", async () => {
    const rootResponse = await exports.default.fetch("http://localhost/");
    expect(rootResponse.status).toBe(200);
    const rootBody = (await rootResponse.json()) as {
      name: string;
      status: string;
      mcpEndpoint: string;
    };
    expect(rootBody.name).toBe("learn-mcp-step-01");
    expect(rootBody.mcpEndpoint).toBe("/mcp");

    const missingResponse = await exports.default.fetch("http://localhost/missing");
    expect(missingResponse.status).toBe(404);
  });
});
