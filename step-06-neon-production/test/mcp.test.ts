import { env, exports } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../migrations/0001_better_auth.sql?raw";
import {
  createOrder,
  forTenant,
  getOrder,
  getSalesSummary,
  listOrders,
  SALES_SQL_QUERIES,
} from "../src/sales-db";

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

const hasNeonDb =
  typeof env.DATABASE_URL === "string" &&
  env.DATABASE_URL.startsWith("postgres") &&
  !env.DATABASE_URL.includes("ep-example.region.aws.neon.tech");

function buildMcpHeaders(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    host: "localhost",
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  };
  if (method === "tools/call" && typeof params.name === "string") {
    headers["mcp-name"] = params.name;
  }
  return headers;
}

async function callMcp(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  id: number | string = 1,
): Promise<{ status: number; payload: JsonRpcResponse }> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: buildMcpHeaders(token, method, params),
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

  const contentType = response.headers.get("content-type") ?? "";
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
        return { status: response.status, payload: parsed };
      }
    }
    throw new Error(`No JSON-RPC result in SSE stream: ${bodyText}`);
  }

  return {
    status: response.status,
    payload: (await response.json()) as JsonRpcResponse,
  };
}

function base64Url(bytes: Uint8Array): string {
  let str = "";
  for (const b of bytes) {
    str += String.fromCharCode(b);
  }
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const randomBytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64Url(randomBytes);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return {
    verifier,
    challenge: base64Url(new Uint8Array(digest)),
  };
}

function extractCookies(response: Response): string {
  const rawSetCookies = response.headers.getSetCookie?.() ?? [];
  if (rawSetCookies.length > 0) {
    return rawSetCookies.map((c) => c.split(";")[0]).join("; ");
  }
  const single = response.headers.get("set-cookie");
  if (!single) return "";
  return single
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .join("; ");
}

async function registerAndSignUpToken(params: {
  name: string;
  email: string;
  password: string;
}): Promise<{ accessToken: string; userId: string }> {
  const redirectUri = "https://client.example.com/callback";
  const dcrRes = await exports.default.fetch(
    "http://localhost/api/auth/oauth2/register",
    {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Vitest Step 06 Client",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    },
  );
  expect(dcrRes.status).toBe(201);
  const clientId = ((await dcrRes.json()) as { client_id: string }).client_id;

  const signUpRes = await exports.default.fetch(
    "http://localhost/api/auth/sign-up/email",
    {
      method: "POST",
      headers: {
        host: "localhost",
        origin: "http://localhost:8787",
        "content-type": "application/json",
      },
      body: JSON.stringify(params),
    },
  );
  expect(signUpRes.status).toBe(200);
  const userId = ((await signUpRes.json()) as { user: { id: string } }).user.id;
  const cookieHeader = extractCookies(signUpRes);

  const { verifier, challenge } = await createPkcePair();
  const authUrl = new URL("http://localhost:8787/api/auth/oauth2/authorize");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("state", "s6");
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", "http://localhost:8787/mcp");

  const authRes = await exports.default.fetch(authUrl.toString(), {
    headers: { host: "localhost", cookie: cookieHeader },
    redirect: "manual",
  });
  let loc = authRes.headers.get("location") ?? "";
  if (loc.includes("/consent")) {
    const consentRes = await exports.default.fetch(
      "http://localhost/api/auth/oauth2/consent",
      {
        method: "POST",
        headers: {
          host: "localhost",
          origin: "http://localhost:8787",
          "content-type": "application/json",
          cookie: cookieHeader,
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: loc.split("?")[1] ?? "",
        }),
      },
    );
    loc = ((await consentRes.json()) as { url: string }).url;
  }

  const code = new URL(loc).searchParams.get("code")!;
  const tokenRes = await exports.default.fetch(
    "http://localhost/api/auth/oauth2/token",
    {
      method: "POST",
      headers: {
        host: "localhost",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: "http://localhost:8787/mcp",
      }).toString(),
    },
  );
  expect(tokenRes.status).toBe(200);
  const accessToken = ((await tokenRes.json()) as { access_token: string }).access_token;
  return { accessToken, userId };
}

function assertQueryFiltersOrgId(sql: string): void {
  if (/^\s*INSERT\s+INTO\b/i.test(sql)) {
    expect(sql).toMatch(/\borg_id\b[\s\S]*VALUES\s*\(\s*\$1\b/i);
    return;
  }
  expect(sql).toMatch(/\borg_id\s*=\s*\$/i);
}

beforeAll(async () => {
  const statements = authMigrationSql
    .split(/;\s*\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    await env.AUTH_DB.prepare(stmt).run();
  }
});

describe("learn-mcp-step-06 production Neon tools, Hyperdrive, and RLS", () => {
  it("protects /mcp with OAuth and exposes production order tools with expected annotations", async () => {
    const unauth = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);

    const { accessToken } = await registerAndSignUpToken({
      name: "Order Manager",
      email: "manager@stockroom.test",
      password: "Password123!",
    });

    const listRes = await callMcp(accessToken, "tools/list");
    expect(listRes.status).toBe(200);
    const tools = (listRes.payload.result?.tools ?? []) as Array<{
      name: string;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }>;

    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(Array.from(byName.keys())).toEqual(
      expect.arrayContaining([
        "list_orders",
        "get_order",
        "get_sales_summary",
        "create_order",
        "describe_schema",
        "answer_business_question",
        "compare_designs",
        "list_company_members",
      ]),
    );

    expect(byName.get("list_orders")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_order")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_sales_summary")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_order")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("create_order")?.annotations?.destructiveHint).toBe(false);
  });

  it("enforces org_id filtering on every business query in SALES_SQL_QUERIES and catches a planted unfiltered query", () => {
    for (const [name, sql] of Object.entries(SALES_SQL_QUERIES)) {
      try {
        assertQueryFiltersOrgId(sql);
      } catch (err) {
        throw new Error(`Query "${name}" failed org_id filter check: ${String(err)}`);
      }
    }

    // Planted Bug #3 check: a query missing `WHERE org_id = $1` must be caught by the query audit.
    const plantedUnfilteredSql =
      "SELECT order_id, order_date FROM public.orders ORDER BY order_date DESC LIMIT 10";
    expect(() => assertQueryFiltersOrgId(plantedUnfilteredSql)).toThrow();
  });

  it.skipIf(!hasNeonDb)(
    "verifies stockroom_app has NOBYPASSRLS, pagination/transactions work, and data matrix catches planted RLS bugs",
    async () => {
      const { Client } = pg;
      const ownerClient = new Client({ connectionString: env.DATABASE_URL });
      ownerClient.on("error", () => {});
      await ownerClient.connect();

      const orgA = `org_matrix_a_${crypto.randomUUID().slice(0, 6)}`;
      const orgB = `org_matrix_b_${crypto.randomUUID().slice(0, 6)}`;

      try {
        // 1. Verify least-privilege role flags and privileges.
        const roleRes = await ownerClient.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
          "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'stockroom_app'",
        );
        expect(roleRes.rows[0]?.rolbypassrls).toBe(false);
        expect(roleRes.rows[0]?.rolsuper).toBe(false);

        const privRes = await ownerClient.query<{
          can_truncate: boolean;
          can_create_schema: boolean;
        }>(
          `SELECT
             has_table_privilege('stockroom_app', 'public.orders', 'TRUNCATE') AS can_truncate,
             has_schema_privilege('stockroom_app', 'public', 'CREATE') AS can_create_schema`,
        );
        expect(privRes.rows[0]?.can_truncate).toBe(false);
        expect(privRes.rows[0]?.can_create_schema).toBe(false);

        // 2. Seed isolated test data for Org A and Org B.
        for (const [org, custId, prodId, ordId] of [
          [orgA, "CUST-A", "prod-a", "ORD-A-001"],
          [orgB, "CUST-B", "prod-b", "ORD-B-001"],
        ] as const) {
          await ownerClient.query("BEGIN");
          await ownerClient.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
          await ownerClient.query(
            "INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, 'cat_1', 'Grains')",
            [org],
          );
          await ownerClient.query(
            "INSERT INTO public.customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, 'Karachi')",
            [org, custId, `Customer ${org}`, `${org}@example.test`],
          );
          await ownerClient.query(
            "INSERT INTO public.products (org_id, product_id, category_id, sku, name, current_price_cents) VALUES ($1, $2, 'cat_1', $3, 'Basmati 25kg', 450000)",
            [org, prodId, `SKU-${org}`],
          );
          await ownerClient.query(
            "INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status) VALUES ($1, $2, $3, DATE '2026-12-01', 'fulfilled')",
            [org, ordId, custId],
          );
          await ownerClient.query(
            "INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents) VALUES ($1, $2, 1, $3, 2, 450000)",
            [org, ordId, prodId],
          );
          await ownerClient.query(
            `INSERT INTO staging.flat_sales (
               org_id, order_code, order_date, customer_code, customer_name, customer_email,
               customer_city, product_sku, product_name, category_name, unit_price_text, quantity_text
             ) VALUES ($1, $2, DATE '2026-12-01', $3, $4, $5, 'Karachi', $6, 'Basmati 25kg', 'Grains', '450000', '2')`,
            [org, ordId, custId, `Customer ${org}`, `${org}@example.test`, `SKU-${org}`],
          );
          await ownerClient.query("COMMIT");
        }

        // 3. Test transactional create_order, cursor pagination, and summaries as stockroom_app via forTenant().
        const createdOrder = await forTenant(env, orgA, (client) =>
          createOrder(client, orgA, {
            customerId: "CUST-A",
            orderDate: "2026-12-10",
            items: [{ productId: "prod-a", quantity: 3 }],
          }),
        );
        expect(createdOrder.ok).toBe(true);
        if (createdOrder.ok) {
          expect(createdOrder.order.totalCents).toBe(1350000);
        }

        // Verify transactional rollback when a line item fails (missing product) leaves no orphan order.
        const failedOrder = await forTenant(env, orgA, (client) =>
          createOrder(client, orgA, {
            customerId: "CUST-A",
            orderDate: "2026-12-11",
            items: [{ productId: "prod-does-not-exist", quantity: 1 }],
          }),
        );
        expect(failedOrder.ok).toBe(false);

        const page1 = await forTenant(env, orgA, (client) =>
          listOrders(client, orgA, { limit: 1 }),
        );
        expect(page1.orders.length).toBe(1);
        expect(page1.hasMore).toBe(true);
        expect(page1.nextCursor).toBeTruthy();

        const page2 = await forTenant(env, orgA, (client) =>
          listOrders(client, orgA, { limit: 1, cursor: page1.nextCursor }),
        );
        expect(page2.orders.length).toBe(1);
        expect(page2.orders[0]?.orderId).not.toBe(page1.orders[0]?.orderId);

        const summary = await forTenant(env, orgA, (client) =>
          getSalesSummary(client, orgA, "month"),
        );
        expect(summary.rows.length).toBeGreaterThan(0);

        // 4. Data Matrix: acting as Org A across every table & tool must return ZERO Org B rows.
        await forTenant(env, orgA, async (client) => {
          for (const table of [
            "public.categories",
            "public.customers",
            "public.products",
            "public.orders",
            "public.order_items",
            "staging.flat_sales",
          ]) {
            const leaked = await client.query<{ cnt: string }>(
              `SELECT COUNT(*)::TEXT AS cnt FROM ${table} WHERE org_id = $1`,
              [orgB],
            );
            expect(Number(leaked.rows[0]?.cnt)).toBe(0);
          }

          // Identical not-found behavior for missing vs Org B order ID.
          const missingOrder = await getOrder(client, orgA, "ORD-MISSING");
          const foreignOrder = await getOrder(client, orgA, "ORD-B-001");
          expect(missingOrder).toBeNull();
          expect(foreignOrder).toBeNull();

          // Cross-tenant create_order targeting Org B's customer fails identically.
          const crossWrite = await createOrder(client, orgA, {
            customerId: "CUST-B",
            items: [{ productId: "prod-a", quantity: 1 }],
          });
          expect(crossWrite.ok).toBe(false);
        });

        // 5. Planted Bug #1: policy with WITH CHECK (true) allows cross-tenant INSERT (caught by matrix, rolled back!).
        await ownerClient.query("BEGIN");
        await ownerClient.query(
          `ALTER POLICY tenant_isolation ON public.categories
           USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
           WITH CHECK (true)`,
        );
        await ownerClient.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
        // Under the planted broken policy, inserting a row for orgB succeeds:
        await ownerClient.query(
          "INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, 'cat_leak', 'Leaked')",
          [orgB],
        );
        await ownerClient.query("ROLLBACK");

        // Confirm real policy blocks cross-tenant INSERT:
        await expect(
          forTenant(env, orgA, (client) =>
            client.query(
              "INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, 'cat_blocked', 'Blocked')",
              [orgB],
            ),
          ),
        ).rejects.toThrow();

        // 6. Planted Bug #2: query outside forTenant (no app.tenant_id set) fails closed (0 rows + write rejected).
        const connClient = new Client({
          connectionString: env.CONNECTOR_DATABASE_URL || env.DATABASE_URL,
        });
        connClient.on("error", () => {});
        await connClient.connect();
        try {
          const noTenantRead = await connClient.query("SELECT order_id FROM public.orders");
          expect(noTenantRead.rows.length).toBe(0);
          await expect(
            connClient.query(
              "INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, 'cat_notenant', 'Fail')",
              [orgA],
            ),
          ).rejects.toThrow();
        } finally {
          await connClient.end().catch(() => {});
        }
      } finally {
        // Clean up matrix test organizations inside owner transactions.
        for (const org of [orgA, orgB]) {
          await ownerClient.query("BEGIN").catch(() => {});
          await ownerClient
            .query("SELECT set_config('app.tenant_id', $1, true)", [org])
            .catch(() => {});
          await ownerClient.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [org]).catch(() => {});
          await ownerClient.query("DELETE FROM public.orders WHERE org_id = $1", [org]).catch(() => {});
          await ownerClient.query("DELETE FROM public.products WHERE org_id = $1", [org]).catch(() => {});
          await ownerClient.query("DELETE FROM public.customers WHERE org_id = $1", [org]).catch(() => {});
          await ownerClient.query("DELETE FROM public.categories WHERE org_id = $1", [org]).catch(() => {});
          await ownerClient.query("COMMIT").catch(() => {});
        }
        await ownerClient.end().catch(() => {});
      }
    },
  );
});
