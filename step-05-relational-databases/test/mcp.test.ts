import { env, exports } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../migrations/0001_better_auth.sql?raw";
import m001 from "../db/migrations/001_staging_flat_sales.sql?raw";
import m002 from "../db/migrations/002_1nf_atomic_sales.sql?raw";
import m003 from "../db/migrations/003_2nf_orders_and_items.sql?raw";
import m004 from "../db/migrations/004_3nf_sales_schema.sql?raw";
import {
  answerBusinessQuestion,
  BUSINESS_QUESTIONS,
  compareDesigns,
  describeSalesSchema,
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

const hasRealNeonUrl =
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
        client_name: "Vitest Step 05 Client",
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
  authUrl.searchParams.set("state", "s5");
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

beforeAll(async () => {
  const statements = authMigrationSql
    .split(/;\s*\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    await env.AUTH_DB.prepare(stmt).run();
  }
});

describe("learn-mcp-step-05 Neon sales MCP server", () => {
  it("protects /mcp with OAuth and exposes read-only sales tools (without KV notes tools)", async () => {
    const unauth = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);

    const { accessToken } = await registerAndSignUpToken({
      name: "Sales Analyst",
      email: "analyst@stockroom.test",
      password: "Password123!",
    });

    const listRes = await callMcp(accessToken, "tools/list");
    expect(listRes.status).toBe(200);
    const tools = (listRes.payload.result?.tools ?? []) as Array<{
      name: string;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }>;
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "describe_schema",
        "answer_business_question",
        "compare_designs",
        "list_company_members",
      ]),
    );
    expect(names).not.toContain("create_note");
    expect(names).not.toContain("list_notes");

    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?.annotations?.readOnlyHint).toBe(true);
      expect(tool?.annotations?.destructiveHint).toBe(false);
    }

    const rootRes = await exports.default.fetch("http://localhost/");
    expect(rootRes.status).toBe(200);
    const rootBody = (await rootRes.json()) as { name: string; database: string };
    expect(rootBody.name).toBe("learn-mcp-step-05");
    expect(rootBody.database).toBe("neon-postgres");
  });

  it("enforces org_id composite primary and foreign keys across all 3NF SQL migrations", () => {
    expect(m001).toContain("CREATE TABLE IF NOT EXISTS staging.flat_sales");
    expect(m002).toContain("PRIMARY KEY (org_id, order_code, line_number)");
    expect(m003).toContain("FOREIGN KEY (org_id, order_code)");
    expect(m004).toContain("PRIMARY KEY (org_id, category_id)");
    expect(m004).toContain("PRIMARY KEY (org_id, customer_id)");
    expect(m004).toContain("PRIMARY KEY (org_id, product_id)");
    expect(m004).toContain("PRIMARY KEY (org_id, order_id)");
    expect(m004).toContain("PRIMARY KEY (org_id, order_id, line_number)");
    expect(m004).toContain("FOREIGN KEY (org_id, category_id)");
    expect(m004).toContain("FOREIGN KEY (org_id, customer_id)");
    expect(m004).toContain("FOREIGN KEY (org_id, product_id)");
    expect(m004).toContain("unit_price_cents INTEGER NOT NULL");
  });

  it.skipIf(!hasRealNeonUrl)(
    "runs migrations, all 10 business questions, compare_designs, and tenant scoping against Neon",
    async () => {
      const { Client } = pg;
      const client = new Client({ connectionString: env.DATABASE_URL });
      client.on("error", (err) => {
        console.error("Test pg error:", err.message);
      });
      await client.connect();
      try {
        await client.query("BEGIN");
        await client.query(m001);
        await client.query(m002);
        await client.query(m003);
        await client.query(m004);
        await client.query("COMMIT");

        const tables = await describeSalesSchema(client);
        expect(tables.map((t) => `${t.schema}.${t.table}`)).toEqual(
          expect.arrayContaining([
            "public.categories",
            "public.customers",
            "public.products",
            "public.orders",
            "public.order_items",
            "staging.flat_sales",
          ]),
        );

        for (const q of BUSINESS_QUESTIONS) {
          const answer = await answerBusinessQuestion(client, "demo_org_stockroom", q);
          expect(answer.rows.length).toBeGreaterThan(0);
        }

        const otherOrg = await answerBusinessQuestion(
          client,
          "org_does_not_exist",
          "best_customers",
        );
        expect(otherOrg.rows.length).toBe(0);

        const cityCompare = await compareDesigns(
          client,
          "demo_org_stockroom",
          "city_anomalies",
        );
        expect(
          cityCompare.flatDesignRows.filter((r) => r.customer_name === "Karachi Foods").length,
        ).toBeGreaterThan(1);
        expect(
          cityCompare.normalized3nfRows.filter((r) => r.customer_name === "Karachi Foods").length,
        ).toBe(1);
      } finally {
        await client.end().catch(() => {});
      }
    },
  );
});
