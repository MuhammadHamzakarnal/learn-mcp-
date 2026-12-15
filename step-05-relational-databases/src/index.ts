import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { z } from "zod";
import {
  createAuth,
  resolveBaseUrl,
  resolveUserMembership,
} from "./auth";
import { renderConsentPage, renderLoginPage } from "./pages";
import {
  answerBusinessQuestion,
  BUSINESS_QUESTIONS,
  compareDesigns,
  describeSalesSchema,
  DESIGN_COMPARISONS,
  withNeonClient,
} from "./sales-db";

export interface CallerContext extends Record<string, unknown> {
  userId: string;
  orgId: string;
  orgName: string;
  role: string;
}

const describeSchemaInputSchema = z.object({});

const describeSchemaOutputSchema = z.object({
  tables: z.array(
    z.object({
      schema: z.string(),
      table: z.string(),
      columns: z.array(
        z.object({
          name: z.string(),
          dataType: z.string(),
          nullable: z.boolean(),
        }),
      ),
      primaryKey: z.array(z.string()),
      foreignKeys: z.array(
        z.object({
          constraintName: z.string(),
          columns: z.array(z.string()),
          referencesTable: z.string(),
        }),
      ),
      uniqueConstraints: z.array(z.array(z.string())),
    }),
  ),
  designNotes: z.array(z.string()),
});

const answerBusinessQuestionInputSchema = z.object({
  question: z
    .enum(BUSINESS_QUESTIONS)
    .describe(
      "Fixed business question to answer from the normalized 3NF sales database for the signed-in company.",
    ),
});

const answerBusinessQuestionOutputSchema = z.object({
  question: z.enum(BUSINESS_QUESTIONS),
  organizationId: z.string(),
  summary: z.string(),
  rows: z.array(z.record(z.string(), z.unknown())),
});

const compareDesignsInputSchema = z.object({
  comparison: z
    .enum(DESIGN_COMPARISONS)
    .describe(
      "Comparison scenario running the same business question against staging.flat_sales and the normalized 3NF tables.",
    ),
});

const compareDesignsOutputSchema = z.object({
  comparison: z.enum(DESIGN_COMPARISONS),
  organizationId: z.string(),
  anomalyExplanation: z.string(),
  flatDesignRows: z.array(z.record(z.string(), z.unknown())),
  normalized3nfRows: z.array(z.record(z.string(), z.unknown())),
});

const listCompanyMembersInputSchema = z.object({});

const companyMemberSchema = z.object({
  userId: z.string(),
  name: z.string().nullable(),
  email: z.string(),
  role: z.string(),
  joinedAt: z.string(),
});

const listCompanyMembersOutputSchema = z.object({
  organizationId: z.string(),
  organizationName: z.string(),
  members: z.array(companyMemberSchema),
});

function databaseErrorResult(error: unknown) {
  const message =
    error instanceof Error ? error.message : "Database query failed.";
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Unable to query Neon Postgres: ${message}`,
      },
    ],
  };
}

/**
 * Builds a fresh stateless MCP server for one authenticated request.
 * Auth stays in D1; business sales data lives in Neon Postgres scoped to `caller.orgId`.
 */
function createServer(workerEnv: Env, caller: CallerContext): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-05", version: "0.1.0" },
    {
      instructions: `Answer sales questions for Stockroom company "${caller.orgName}" (${caller.orgId}, role: ${caller.role}) using Neon Postgres. Call describe_schema to explain the 3NF design, answer_business_question for company sales metrics, and compare_designs to contrast the flat spreadsheet with the 3NF schema.`,
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Database Schema",
      description:
        "Inspect the tables, columns, primary keys, unique constraints, and foreign keys of Stockroom's Neon sales schema (staging.flat_sales vs normalized 3NF tables). Does not return sample rows.",
      inputSchema: describeSchemaInputSchema,
      outputSchema: describeSchemaOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const tables = await withNeonClient(workerEnv.DATABASE_URL, (client) =>
          describeSalesSchema(client),
        );
        const designNotes = [
          "Every 3NF table includes org_id in its primary key and foreign keys so no row can reference another company's data.",
          "order_items.unit_price_cents is a deliberate copy of the sale-time price so historical invoices stay immutable when products.current_price_cents changes.",
          "staging.flat_sales preserves the messy raw spreadsheet to demonstrate 1NF, update, insert, and delete anomalies.",
        ];
        const summaryLines = tables.map(
          (t) =>
            `- ${t.schema}.${t.table} (PK: ${t.primaryKey.join(", ") || "none"}; columns: ${t.columns.map((c) => c.name).join(", ")})`,
        );

        return {
          content: [
            {
              type: "text",
              text: [
                `Found ${tables.length} schema tables in Neon Postgres:`,
                ...summaryLines,
                "",
                ...designNotes.map((n) => `Note: ${n}`),
              ].join("\n"),
            },
          ],
          structuredContent: {
            tables,
            designNotes,
          },
        };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Sales Business Question",
      description:
        "Run one of ten fixed, parameterized read-only SQL queries against the normalized 3NF Neon sales tables for the signed-in user's company (monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, average_order_value, repeat_customers, recent_orders, price_changes_preserved, quarterly_summary).",
      inputSchema: answerBusinessQuestionInputSchema,
      outputSchema: answerBusinessQuestionOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      try {
        const result = await withNeonClient(workerEnv.DATABASE_URL, (client) =>
          answerBusinessQuestion(client, caller.orgId, question),
        );

        const hint =
          result.rows.length === 0
            ? ` No sales rows found for company ${caller.orgId}; run \`npm run db:seed -- ${caller.orgId}\` to copy Stockroom sample data into this company.`
            : "";

        return {
          content: [
            {
              type: "text",
              text: `${result.summary}${hint}\n${JSON.stringify(result.rows, null, 2)}`,
            },
          ],
          structuredContent: {
            question: result.question,
            organizationId: caller.orgId,
            summary: result.summary,
            rows: result.rows,
          },
        };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs 3NF Designs",
      description:
        "Run a side-by-side comparison against staging.flat_sales and the normalized 3NF tables to show the exact anomalies (split cities, unparseable multi-item cells, composite categories, dropped spend) caused by the flat spreadsheet.",
      inputSchema: compareDesignsInputSchema,
      outputSchema: compareDesignsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ comparison }) => {
      try {
        const result = await withNeonClient(workerEnv.DATABASE_URL, (client) =>
          compareDesigns(client, caller.orgId, comparison),
        );

        return {
          content: [
            {
              type: "text",
              text: [
                result.anomalyExplanation,
                `Flat rows (${result.flatDesignRows.length}): ${JSON.stringify(result.flatDesignRows)}`,
                `3NF rows (${result.normalized3nfRows.length}): ${JSON.stringify(result.normalized3nfRows)}`,
              ].join("\n\n"),
            },
          ],
          structuredContent: {
            comparison: result.comparison,
            organizationId: caller.orgId,
            anomalyExplanation: result.anomalyExplanation,
            flatDesignRows: result.flatDesignRows,
            normalized3nfRows: result.normalized3nfRows,
          },
        };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "List all members and their roles in your Stockroom customer company. Restricted to company admins only.",
      inputSchema: listCompanyMembersInputSchema,
      outputSchema: listCompanyMembersOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (caller.role !== "admin" && caller.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Forbidden (403): list_company_members requires the "admin" role. Your current role in ${caller.orgName} is "${caller.role}".`,
            },
          ],
        };
      }

      const result = await workerEnv.AUTH_DB
        .prepare(
          `SELECT m.userId AS userId, u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
           FROM member m
           INNER JOIN user u ON u.id = m.userId
           WHERE m.organizationId = ?
           ORDER BY m.createdAt ASC`,
        )
        .bind(caller.orgId)
        .all<z.infer<typeof companyMemberSchema>>();

      const members = result.results ?? [];
      const lines = members.map(
        (m) => `- ${m.name ?? m.email} (${m.email}) — role: ${m.role}`,
      );

      return {
        content: [
          {
            type: "text",
            text: `Company "${caller.orgName}" (${caller.orgId}) has ${members.length} member(s):\n${lines.join("\n")}`,
          },
        ],
        structuredContent: {
          organizationId: caller.orgId,
          organizationName: caller.orgName,
          members,
        },
      };
    },
  );

  return server;
}

export const mcpHandler = createMcpHandler(
  () => {
    const authCtx = getMcpAuthContext();
    const caller = authCtx?.props as CallerContext | undefined;
    if (!caller?.userId || !caller?.orgId) {
      throw new Error("Missing verified caller context on /mcp request.");
    }
    return createServer(env, caller);
  },
  { route: "/mcp" },
);

function jsonRpcForbidden(message: string): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32001, message },
      id: null,
    }),
    {
      status: 403,
      headers: { "Content-Type": "application/json" },
    },
  );
}

export default {
  async fetch(
    request: Request,
    workerEnv: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/login" && request.method === "GET") {
      return new Response(renderLoginPage(), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (url.pathname === "/consent" && request.method === "GET") {
      return new Response(renderConsentPage(), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    const auth = createAuth(workerEnv, { request });

    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return oauthProviderAuthServerMetadata(auth)(request);
    }

    if (url.pathname === "/.well-known/openid-configuration") {
      return oauthProviderOpenIdConfigMetadata(auth)(request);
    }

    if (
      url.pathname.startsWith("/.well-known/") ||
      url.pathname.startsWith("/api/auth/")
    ) {
      return auth.handler(request);
    }

    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") {
        return mcpHandler(request, workerEnv, ctx);
      }

      const baseURL = resolveBaseUrl(workerEnv, request);
      const protectedHandler = requireMcpAuth(
        auth,
        async (authedRequest, claims) => {
          const userId = typeof claims.sub === "string" ? claims.sub : "";
          const orgId = typeof claims.orgId === "string" ? claims.orgId : "";
          if (!userId || !orgId) {
            return jsonRpcForbidden("Forbidden: token is missing user or organization identity.");
          }

          const membership = await resolveUserMembership(
            workerEnv.AUTH_DB,
            userId,
            orgId,
          );
          if (!membership) {
            return jsonRpcForbidden(
              "Forbidden: you are not an active member of this organization.",
            );
          }

          const caller: CallerContext = {
            userId,
            orgId: membership.orgId,
            orgName: membership.orgName,
            role: membership.role,
          };

          const ctxWithProps = Object.assign(Object.create(ctx), {
            props: caller,
          }) as ExecutionContext & { props: CallerContext };

          return mcpHandler(authedRequest, workerEnv, ctxWithProps);
        },
        {
          resource: `${baseURL}/mcp`,
        },
      );

      return protectedHandler(request);
    }

    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-05",
        status: "ok",
        mcpEndpoint: "/mcp",
        authProtected: true,
        database: "neon-postgres",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
};
