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
  createOrder,
  describeSalesSchema,
  DESIGN_COMPARISONS,
  forTenant,
  getOrder,
  getSalesSummary,
  listOrders,
  SUMMARY_GROUP_BY,
} from "./sales-db";

export interface CallerContext extends Record<string, unknown> {
  userId: string;
  orgId: string;
  orgName: string;
  role: string;
}

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must use YYYY-MM-DD format.");

const listOrdersInputSchema = z.object({
  startDate: isoDateSchema.optional().describe("Optional inclusive start date (YYYY-MM-DD)."),
  endDate: isoDateSchema.optional().describe("Optional inclusive end date (YYYY-MM-DD)."),
  customerId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Optional customer ID filter (e.g. 'CUST-01')."),
  productId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Optional product ID filter (e.g. 'sku-rice-25k')."),
  status: z
    .enum(["pending", "fulfilled", "cancelled"])
    .optional()
    .describe("Optional order status filter."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Orders per page (1 to 50)."),
  cursor: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .optional()
    .describe("Opaque pagination cursor returned by the previous list_orders call."),
});

const listOrdersOutputSchema = z.object({
  organizationId: z.string(),
  viaHyperdrive: z.boolean(),
  orders: z.array(
    z.object({
      orderId: z.string(),
      orderDate: z.string(),
      status: z.string(),
      customerId: z.string(),
      customerName: z.string(),
      city: z.string(),
      lineCount: z.number().int(),
      orderTotalCents: z.number().int(),
    }),
  ),
  totalReturned: z.number().int(),
  hasMore: z.boolean(),
  nextCursor: z.string().optional(),
});

const getOrderInputSchema = z.object({
  orderId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe("Order ID to fetch (e.g. 'ORD-2026-001')."),
});

const getOrderOutputSchema = z.object({
  organizationId: z.string(),
  order: z.object({
    orderId: z.string(),
    orderDate: z.string(),
    status: z.string(),
    customerId: z.string(),
    customerName: z.string(),
    city: z.string(),
    totalCents: z.number().int(),
    items: z.array(
      z.object({
        lineNumber: z.number().int(),
        productId: z.string(),
        sku: z.string(),
        productName: z.string(),
        quantity: z.number().int(),
        unitPriceCents: z.number().int(),
        lineTotalCents: z.number().int(),
      }),
    ),
  }),
});

const getSalesSummaryInputSchema = z.object({
  groupBy: z
    .enum(SUMMARY_GROUP_BY)
    .describe("Dimension to summarize revenue by: 'month', 'product', or 'customer'."),
  startDate: isoDateSchema.optional().describe("Optional inclusive start date (YYYY-MM-DD)."),
  endDate: isoDateSchema.optional().describe("Optional inclusive end date (YYYY-MM-DD)."),
});

const getSalesSummaryOutputSchema = z.object({
  organizationId: z.string(),
  groupBy: z.enum(SUMMARY_GROUP_BY),
  rows: z.array(z.record(z.string(), z.unknown())),
});

const createOrderInputSchema = z.object({
  customerId: z
    .string()
    .trim()
    .min(1, "customerId is required.")
    .max(64)
    .describe("Existing customer ID in your company (e.g. 'CUST-01')."),
  orderDate: isoDateSchema
    .optional()
    .describe("Optional order date (YYYY-MM-DD). Defaults to today's UTC date."),
  items: z
    .array(
      z.object({
        productId: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .describe("Existing product ID in your company (e.g. 'sku-rice-25k')."),
        quantity: z
          .number()
          .int()
          .min(1, "Quantity must be at least 1.")
          .max(10000, "Quantity cannot exceed 10000 per line."),
      }),
    )
    .min(1, "At least one order item is required.")
    .max(50, "Cannot exceed 50 items in one order."),
});

const createOrderOutputSchema = z.object({
  organizationId: z.string(),
  order: z.object({
    orderId: z.string(),
    orderDate: z.string(),
    status: z.string(),
    customerId: z.string(),
    customerName: z.string(),
    totalCents: z.number().int(),
    items: z.array(
      z.object({
        lineNumber: z.number().int(),
        productId: z.string(),
        productName: z.string(),
        quantity: z.number().int(),
        unitPriceCents: z.number().int(),
        lineTotalCents: z.number().int(),
      }),
    ),
  }),
});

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
  question: z.enum(BUSINESS_QUESTIONS),
});

const answerBusinessQuestionOutputSchema = z.object({
  question: z.enum(BUSINESS_QUESTIONS),
  organizationId: z.string(),
  summary: z.string(),
  rows: z.array(z.record(z.string(), z.unknown())),
});

const compareDesignsInputSchema = z.object({
  comparison: z.enum(DESIGN_COMPARISONS),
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

/**
 * Returns a generic recoverable error without leaking raw Postgres errors or tenant rows.
 */
function safeDatabaseError(contextLabel: string, error: unknown) {
  const errName = error instanceof Error ? error.name : "Error";
  console.error(`${contextLabel} failed (${errName})`);
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `${contextLabel} could not be completed. Check your inputs (or pagination cursor) and try again.`,
      },
    ],
  };
}

function createServer(workerEnv: Env, caller: CallerContext): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-06", version: "0.1.0" },
    {
      instructions: `Production sales assistant for Stockroom company "${caller.orgName}" (${caller.orgId}, role: ${caller.role}). All queries run through Hyperdrive inside a transaction with forced Postgres row-level security. Use list_orders to page through orders, get_order to inspect one order, get_sales_summary for totals, and create_order to record a new order.`,
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List Orders",
      description:
        "List paginated Stockroom customer orders for your company with optional date range, customer, product, and status filters. Pass nextCursor to page through large histories.",
      inputSchema: listOrdersInputSchema,
      outputSchema: listOrdersOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (filters) => {
      try {
        const result = await forTenant(
          workerEnv,
          caller.orgId,
          async (client, meta) => ({
            ...(await listOrders(client, caller.orgId, filters)),
            viaHyperdrive: meta.viaHyperdrive,
          }),
        );

        const lines = result.orders.map(
          (o) =>
            `- ${o.orderId} (${o.orderDate}, ${o.status}) — ${o.customerName}: ${o.lineCount} item(s), ${o.orderTotalCents} cents`,
        );
        const text =
          result.orders.length === 0
            ? "No orders matched those filters for your company."
            : [
                `Returned ${result.totalReturned} order(s)${result.viaHyperdrive ? " via Hyperdrive" : ""}:`,
                ...lines,
                ...(result.hasMore && result.nextCursor
                  ? [`More orders available; pass cursor "${result.nextCursor}" for the next page.`]
                  : []),
              ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: {
            organizationId: caller.orgId,
            ...result,
          },
        };
      } catch (error) {
        return safeDatabaseError("list_orders", error);
      }
    },
  );

  server.registerTool(
    "get_order",
    {
      title: "Get Order Details",
      description:
        "Fetch one order and its line items by orderId for your company. Call list_orders first if you do not know the order ID.",
      inputSchema: getOrderInputSchema,
      outputSchema: getOrderOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ orderId }) => {
      try {
        const order = await forTenant(workerEnv, caller.orgId, (client) =>
          getOrder(client, caller.orgId, orderId),
        );

        if (!order) {
          // Identical error for missing or cross-tenant order IDs.
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "Order not found. Call list_orders to see orders for your company.",
              },
            ],
          };
        }

        const itemLines = order.items.map(
          (item) =>
            `  ${item.lineNumber}. ${item.productName} (${item.sku}) x${item.quantity} @ ${item.unitPriceCents} = ${item.lineTotalCents} cents`,
        );

        return {
          content: [
            {
              type: "text",
              text: [
                `Order ${order.orderId} (${order.orderDate}, ${order.status}) — ${order.customerName} (${order.city})`,
                `Total: ${order.totalCents} cents`,
                ...itemLines,
              ].join("\n"),
            },
          ],
          structuredContent: {
            organizationId: caller.orgId,
            order,
          },
        };
      } catch (error) {
        return safeDatabaseError("get_order", error);
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Summarize Stockroom sales totals by 'month', 'product', or 'customer' for your company, with optional startDate and endDate filters.",
      inputSchema: getSalesSummaryInputSchema,
      outputSchema: getSalesSummaryOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ groupBy, startDate, endDate }) => {
      try {
        const summary = await forTenant(workerEnv, caller.orgId, (client) =>
          getSalesSummary(client, caller.orgId, groupBy, startDate, endDate),
        );

        return {
          content: [
            {
              type: "text",
              text: `Sales summary grouped by ${groupBy} (${summary.rows.length} row(s)):\n${JSON.stringify(summary.rows, null, 2)}`,
            },
          ],
          structuredContent: {
            organizationId: caller.orgId,
            groupBy: summary.groupBy,
            rows: summary.rows,
          },
        };
      } catch (error) {
        return safeDatabaseError("get_sales_summary", error);
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Customer Order",
      description:
        "Create a new customer order and its line items inside one atomic transaction for your company, copying each product's current catalog price into unit_price_cents. Verify customerId and productId values before calling.",
      inputSchema: createOrderInputSchema,
      outputSchema: createOrderOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customerId, orderDate, items }) => {
      try {
        const outcome = await forTenant(workerEnv, caller.orgId, (client) =>
          createOrder(client, caller.orgId, { customerId, orderDate, items }),
        );

        if (!outcome.ok) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `${outcome.reason} Use list_orders or get_sales_summary to inspect valid customer and product IDs for your company.`,
              },
            ],
          };
        }

        const { order } = outcome;
        return {
          content: [
            {
              type: "text",
              text: `Created order ${order.orderId} (${order.orderDate}) for ${order.customerName}: ${order.items.length} line item(s), total ${order.totalCents} cents.`,
            },
          ],
          structuredContent: {
            organizationId: caller.orgId,
            order,
          },
        };
      } catch (error) {
        return safeDatabaseError("create_order", error);
      }
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Database Schema",
      description:
        "Inspect tables, columns, primary keys, unique constraints, and foreign keys of Stockroom's Neon sales schema.",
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
        const tables = await forTenant(workerEnv, caller.orgId, (client) =>
          describeSalesSchema(client),
        );
        const designNotes = [
          "Every business table enables and forces Row-Level Security (FORCE ROW LEVEL SECURITY) with fail-closed app.tenant_id checks.",
          "Every request executes inside forTenant(), setting set_config('app.tenant_id', $1, true) transaction-locally.",
          "Hyperdrive query caching is disabled so pooled connections never serve another tenant's cached result.",
        ];
        return {
          content: [
            {
              type: "text",
              text: tables
                .map(
                  (t) =>
                    `- ${t.schema}.${t.table} (PK: ${t.primaryKey.join(", ") || "none"})`,
                )
                .join("\n"),
            },
          ],
          structuredContent: { tables, designNotes },
        };
      } catch (error) {
        return safeDatabaseError("describe_schema", error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Sales Business Question",
      description:
        "Run one of ten fixed, parameterized read-only SQL queries against the normalized 3NF Neon sales tables for your company.",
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
        const result = await forTenant(workerEnv, caller.orgId, (client) =>
          answerBusinessQuestion(client, caller.orgId, question),
        );
        return {
          content: [
            {
              type: "text",
              text: `${result.summary}\n${JSON.stringify(result.rows, null, 2)}`,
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
        return safeDatabaseError("answer_business_question", error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs 3NF Designs",
      description:
        "Compare staging.flat_sales against the normalized 3NF tables for your company to show spreadsheet anomalies.",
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
        const result = await forTenant(workerEnv, caller.orgId, (client) =>
          compareDesigns(client, caller.orgId, comparison),
        );
        return {
          content: [
            {
              type: "text",
              text: `${result.anomalyExplanation}\nFlat: ${JSON.stringify(result.flatDesignRows)}\n3NF: ${JSON.stringify(result.normalized3nfRows)}`,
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
        return safeDatabaseError("compare_designs", error);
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
      return {
        content: [
          {
            type: "text",
            text: `Company "${caller.orgName}" (${caller.orgId}) has ${members.length} member(s).`,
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
        name: "learn-mcp-step-06",
        status: "ok",
        mcpEndpoint: "/mcp",
        authProtected: true,
        database: "neon-postgres-hyperdrive-rls",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
};
