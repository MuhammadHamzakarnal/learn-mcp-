import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import migrationSql from "../migrations/0001_better_auth.sql?raw";
import { createCimdFetcher } from "../src/cimd-fetch";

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
  if (
    (method === "tools/call" || method === "prompts/get") &&
    typeof params.name === "string"
  ) {
    headers["mcp-name"] = params.name;
  } else if (method === "resources/read" && typeof params.uri === "string") {
    headers["mcp-name"] = params.uri;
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

async function issueTokenFromCookie(
  cookieHeader: string,
  clientId: string,
): Promise<string> {
  const { verifier, challenge } = await createPkcePair();
  const redirectUri = "https://client.example.com/callback";
  const authUrl = new URL("http://localhost:8787/api/auth/oauth2/authorize");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("state", `state-${crypto.randomUUID().slice(0, 8)}`);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", "http://localhost:8787/mcp");

  const authRes = await exports.default.fetch(authUrl.toString(), {
    method: "GET",
    headers: {
      host: "localhost:8787",
      cookie: cookieHeader,
    },
    redirect: "manual",
  });
  expect(authRes.status).toBe(302);
  let nextLocation = authRes.headers.get("location") ?? "";

  if (nextLocation.startsWith("/consent") || nextLocation.includes("/consent?")) {
    const consentQuery = nextLocation.split("?")[1] ?? "";
    const consentRes = await exports.default.fetch(
      "http://localhost:8787/api/auth/oauth2/consent",
      {
        method: "POST",
        headers: {
          host: "localhost:8787",
          origin: "http://localhost:8787",
          "content-type": "application/json",
          cookie: cookieHeader,
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: consentQuery,
        }),
      },
    );
    expect(consentRes.status).toBe(200);
    const consentJson = (await consentRes.json()) as { url: string };
    nextLocation = consentJson.url;
  }

  const callbackUrl = new URL(nextLocation);
  const code = callbackUrl.searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenRes = await exports.default.fetch(
    "http://localhost:8787/api/auth/oauth2/token",
    {
      method: "POST",
      headers: {
        host: "localhost:8787",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code!,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: "http://localhost:8787/mcp",
      }).toString(),
    },
  );
  expect(tokenRes.status).toBe(200);
  const tokenJson = (await tokenRes.json()) as { access_token: string };
  expect(tokenJson.access_token).toBeTruthy();
  return tokenJson.access_token;
}

async function signUpAndGetToken(params: {
  name: string;
  email: string;
  password: string;
  clientId: string;
}): Promise<{ accessToken: string; userId: string }> {
  const signUpRes = await exports.default.fetch(
    "http://localhost:8787/api/auth/sign-up/email",
    {
      method: "POST",
      headers: {
        host: "localhost:8787",
        origin: "http://localhost:8787",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: params.name,
        email: params.email,
        password: params.password,
      }),
    },
  );
  expect(signUpRes.status).toBe(200);
  const signUpJson = (await signUpRes.json()) as { user: { id: string } };
  const cookieHeader = extractCookies(signUpRes);
  expect(cookieHeader.length).toBeGreaterThan(0);

  const accessToken = await issueTokenFromCookie(cookieHeader, params.clientId);
  return {
    accessToken,
    userId: signUpJson.user.id,
  };
}

beforeAll(async () => {
  const statements = migrationSql
    .split(/;\s*\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    await env.AUTH_DB.prepare(stmt).run();
  }
});

describe("learn-mcp-step-04 OAuth, D1, and tenant-scoped notes", () => {
  it("challenges unauthenticated /mcp calls with 401 and serves discovery metadata", async () => {
    const unauth = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        host: "localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);
    const wwwAuth = unauth.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain("oauth-protected-resource");

    const prmRes = await exports.default.fetch(
      "http://localhost/.well-known/oauth-protected-resource/mcp",
      { headers: { host: "localhost" } },
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prm.resource).toBe("http://localhost:8787/mcp");
    expect(prm.authorization_servers.length).toBeGreaterThan(0);

    const asRes = await exports.default.fetch(
      "http://localhost:8787/.well-known/oauth-authorization-server",
      { headers: { host: "localhost:8787" } },
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint?: string;
      client_id_metadata_document_supported?: boolean;
    };
    expect(asMeta.authorization_endpoint).toContain("/oauth2/authorize");
    expect(asMeta.token_endpoint).toContain("/oauth2/token");
    expect(asMeta.registration_endpoint).toContain("/oauth2/register");
    expect(asMeta.client_id_metadata_document_supported).toBe(true);
  });

  it("isolates notes per user, enforces admin role on list_company_members, and revokes removed members", async () => {
    // Register one DCR test client.
    const dcrRes = await exports.default.fetch(
      "http://localhost:8787/api/auth/oauth2/register",
      {
        method: "POST",
        headers: {
          host: "localhost:8787",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          client_name: "Vitest MCP Client",
          redirect_uris: ["https://client.example.com/callback"],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        }),
      },
    );
    if (dcrRes.status !== 201) {
      throw new Error(`DCR failed (${dcrRes.status}): ${await dcrRes.text()}`);
    }
    expect(dcrRes.status).toBe(201);
    const dcrJson = (await dcrRes.json()) as { client_id: string };

    // User A signs up -> gets personal company as admin.
    const userA = await signUpAndGetToken({
      name: "Alice Admin",
      email: "alice@stockroom.test",
      password: "Password123!",
      clientId: dcrJson.client_id,
    });

    // User A creates a note and lists company members as admin.
    const createdByA = await callMcp(userA.accessToken, "tools/call", {
      name: "create_note",
      arguments: {
        account: "Karachi Foods",
        title: "Alice private pricing note",
        body: "Confidential Q4 discount terms for Karachi Foods.",
        category: "pricing",
      },
    });
    expect(createdByA.status).toBe(200);
    const noteIdA = (
      createdByA.payload.result as { structuredContent: { note: { id: string } } }
    ).structuredContent.note.id;

    const membersAsA = await callMcp(userA.accessToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(membersAsA.status).toBe(200);
    const membersResultA = membersAsA.payload.result as {
      isError?: boolean;
      structuredContent: {
        organizationId: string;
        members: Array<{ userId: string; role: string }>;
      };
    };
    expect(membersResultA.isError).not.toBe(true);
    const orgIdA = membersResultA.structuredContent.organizationId;
    expect(membersResultA.structuredContent.members.some((m) => m.userId === userA.userId && m.role === "admin")).toBe(true);

    // Sign up User B, then move User B into User A's company with role `member`.
    const userBInitial = await signUpAndGetToken({
      name: "Bob Member",
      email: "bob@stockroom.test",
      password: "Password123!",
      clientId: dcrJson.client_id,
    });
    // Replace User B's personal membership with a `member` row in Org A before issuing a fresh token.
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?")
      .bind(userBInitial.userId)
      .run();
    await env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(
        `mem_bob_${crypto.randomUUID().slice(0, 8)}`,
        orgIdA,
        userBInitial.userId,
        "member",
        new Date().toISOString(),
      )
      .run();

    // Sign in User B fresh so their token carries orgIdA.
    const signInB = await exports.default.fetch(
      "http://localhost:8787/api/auth/sign-in/email",
      {
        method: "POST",
        headers: {
          host: "localhost:8787",
          origin: "http://localhost:8787",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "bob@stockroom.test",
          password: "Password123!",
        }),
      },
    );
    expect(signInB.status).toBe(200);
    const cookieB = extractCookies(signInB);
    const tokenB = await issueTokenFromCookie(cookieB, dcrJson.client_id);

    // Bob cannot see Alice's note in list_notes, get_note, or resources/read.
    const bobList = await callMcp(tokenB, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(
      (bobList.payload.result as { structuredContent: { notes: unknown[] } })
        .structuredContent.notes.length,
    ).toBe(0);

    const bobGetAlice = await callMcp(tokenB, "tools/call", {
      name: "get_note",
      arguments: { id: noteIdA },
    });
    expect((bobGetAlice.payload.result as { isError?: boolean }).isError).toBe(true);

    const bobReadAliceResource = await callMcp(tokenB, "resources/read", {
      uri: `note://${noteIdA}`,
    });
    expect(bobReadAliceResource.payload.error).toBeDefined();

    // Bob (role: member) cannot call admin-only list_company_members.
    const bobMembers = await callMcp(tokenB, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    const bobMembersResult = bobMembers.payload.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(bobMembersResult.isError).toBe(true);
    expect(bobMembersResult.content[0]?.text).toContain("403");

    // Removing Bob from D1 revokes access immediately even with his existing JWT.
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?")
      .bind(userBInitial.userId)
      .run();
    const bobAfterRemoval = await callMcp(tokenB, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(bobAfterRemoval.status).toBe(403);
  });

  it("refuses HTTP redirects (301, 302, 303, 307, 308), blocks private hosts, and passes 304 Not Modified in CIMD fetcher", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const fetcher = createCimdFetcher(async () =>
        new Response(null, {
          status,
          headers: { location: "https://attacker.example/client.json" },
        }),
      );
      await expect(
        fetcher("https://chatgpt.com/oauth/client.json"),
      ).rejects.toThrow(/refused redirect/i);
    }

    const notModifiedFetcher = createCimdFetcher(async () =>
      new Response(null, {
        status: 304,
        headers: { etag: '"abc123"' },
      }),
    );
    const res304 = await notModifiedFetcher("https://chatgpt.com/oauth/client.json", {
      headers: { "if-none-match": '"abc123"' },
    });
    expect(res304.status).toBe(304);

    const okFetcher = createCimdFetcher(async () =>
      Response.json({
        client_id: "https://chatgpt.com/oauth/client.json",
        client_name: "ChatGPT",
        redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
      }),
    );
    const res200 = await okFetcher("https://chatgpt.com/oauth/client.json");
    expect(res200.status).toBe(200);

    await expect(
      okFetcher("http://chatgpt.com/oauth/client.json"),
    ).rejects.toThrow(/HTTPS/i);
    await expect(
      okFetcher("https://127.0.0.1/client.json"),
    ).rejects.toThrow(/not public-routable/i);
    await expect(
      okFetcher("https://169.254.169.254/latest/meta-data"),
    ).rejects.toThrow(/not public-routable/i);
  });
});
