import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const greetInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name must not be empty.")
    .max(100, "Name must be 100 characters or fewer.")
    .describe("The person's name to greet."),
});

const greetOutputSchema = z.object({
  greeting: z.string(),
  name: z.string(),
});

const getTimeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "Timezone must not be empty when provided.")
    .max(100, "Timezone must be 100 characters or fewer.")
    .optional()
    .describe(
      "Optional IANA timezone name (for example 'UTC', 'Asia/Karachi', or 'America/New_York'). Defaults to 'UTC'.",
    ),
});

const getTimeOutputSchema = z.object({
  timezone: z.string(),
  iso: z.string(),
  formatted: z.string(),
});

/**
 * Builds a fresh stateless MCP server for a single request.
 * A new instance per request prevents concurrent calls from sharing server or transport state.
 */
function createServer(): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-01", version: "0.1.0" },
    {
      instructions:
        "Use `greet` to welcome a user by name, and use `get_time` to check the current date and time in UTC or a requested IANA timezone.",
    },
  );

  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly welcome greeting for a person by name. Use this when the user asks to greet someone or test the connection.",
      inputSchema: greetInputSchema,
      outputSchema: greetOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's remote MCP server.`;
      const structuredContent = { greeting, name };

      return {
        content: [{ type: "text", text: greeting }],
        structuredContent,
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time in a given IANA timezone (defaults to UTC). Use this for any question about the current time or time in a city or timezone.",
      inputSchema: getTimeInputSchema,
      outputSchema: getTimeOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const targetTimezone = timezone ?? "UTC";
      const now = new Date();

      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: targetTimezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);

        const structuredContent = {
          timezone: targetTimezone,
          iso: now.toISOString(),
          formatted,
        };

        return {
          content: [
            {
              type: "text",
              text: `Current time in ${targetTimezone}: ${formatted}`,
            },
          ],
          structuredContent,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown IANA timezone "${targetTimezone}". Pass a valid IANA timezone such as "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Create the stateless handler once at module scope; it holds no request state and invokes createServer() per request.
const mcpHandler = createMcpHandler(() => createServer(), {
  route: "/mcp",
});

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-01",
        status: "ok",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
};
