Live MCP URL: https://learn-mcp-step-04.0310muhammadhamza356.workers.dev/mcp

# Step 04 Notes: Adding Authorization with Better Auth and D1

**Done when:** `learn-mcp-step-04` protects `/mcp` with OAuth 2.1 via Better Auth + Cloudflare D1 (`AUTH_DB`), serves discovery metadata (`/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`), puts every user into a personal company (`organization` plugin, `admin` / `member` roles), isolates Workers KV notes by `org:<orgId>:user:<userId>:note:<noteId>`, enforces `admin`-only access on `list_company_members`, passes all Vitest tests in the Workers runtime, is deployed, and works in Claude and ChatGPT.

## What was built

- `src/auth.ts` — Request-scoped Better Auth factory (`createAuth(env)`) backed natively by Cloudflare D1 (`AUTH_DB`) with:
  - `jwt({ disableSettingJwtHeader: true })` + `disabledPaths: ["/token"]` — provides `/api/auth/jwks` and asymmetric signing keys without session/access-token path collisions.
  - `organization()` + `ensurePersonalOrganization()` — assigns every user a personal company (`admin` role) on first sign-up/sign-in and sets `activeOrganizationId` on sessions.
  - `mcp({ loginPage: "/login", consentPage: "/consent", resource, allowDynamicClientRegistration: true, customAccessTokenClaims })` — acts as the OAuth 2.1 Authorization Server, stamps `orgId` into access tokens, and serves RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource/mcp`).
  - `cimd({ fetchClientMetadataResource: createCimdFetcher(), metadataProfile: "mcp-2026-07-28" })` — preferred 2026-07-28 Client ID Metadata Document support, with Dynamic Client Registration kept enabled as a fallback for older clients.
  - `resolveUserMembership()` — queries D1's `member` table on **every** `/mcp` request so role changes or member removals take effect immediately.
- `src/cimd-fetch.ts` — Workers-compatible CIMD metadata fetcher (`redirect: "manual"`) that blocks private/loopback hosts, rejects redirects (`301`, `302`, `303`, `307`, `308`), and lets `304 Not Modified` pass through so `@better-auth/cimd` can revalidate cached metadata using `If-None-Match`.
- `src/pages.ts` — Self-contained `/login` (sign in / create account) and `/consent` (authorize / deny scopes) HTML pages.
- `src/index.ts` — Protects `/mcp` with `requireMcpAuth` (verifies JWT signature, issuer, expiry, and `audience === <baseURL>/mcp`, returning `401` + `WWW-Authenticate` when missing/invalid), scopes all KV note keys to `org:<orgId>:user:<userId>:note:<noteId>`, and adds the admin-only `list_company_members` tool.
- `wrangler.jsonc` — Binds `NOTES` (KV) and `AUTH_DB` (D1), sets `compatibility_date: "2026-12-13"`, and aliases `"zod/v4": "zod"` so esbuild bundles a single copy of Zod.
- `migrations/` — Better Auth SQLite/D1 schema generated for `AUTH_DB`.

## CIMD vs. Dynamic Client Registration in Claude and ChatGPT

- **CIMD (`@better-auth/cimd`, preferred in MCP 2026-07-28):** The client uses an HTTPS URL as its `client_id` (for example ChatGPT uses `https://chatgpt.com/oauth/client.json`) and Better Auth fetches and caches that document without creating permanent DCR client rows on every connection. *(Tip: test ChatGPT against your deployed `workers.dev` URL, since local `npm run dev` requests to `chatgpt.com` can hit a 403 bot check.)*
- **Dynamic Client Registration (`allowDynamicClientRegistration: true`):** Kept enabled as a spec-allowed fallback for older MCP clients or Inspector flows that register via `POST /api/auth/oauth2/register`.

## Security Review Checklist

- **Audience & Issuer validation:** `requireMcpAuth` validates JWT signature against JWKS, `issuer`, `exp`, and `audience === ${baseURL}/mcp` (tokens minted for another server are rejected).
- **Identity & Role enforcement:** `userId` (`claims.sub`) and `orgId` (`claims.orgId`) come strictly from the verified token — never from tool inputs — and `resolveUserMembership` re-checks D1 `member` status and `role` on every request.
- **KV Key Isolation:** Both tool handlers and `note://{id}` resources prefix every KV operation with `org:<orgId>:user:<userId>:note:`.
- **CIMD SSRF & Redirect safety:** `createCimdFetcher()` requires HTTPS, rejects loopback/private/link-local hosts, refuses `301`/`302`/`303`/`307`/`308` redirects, and preserves `304 Not Modified`.
- **Secrets:** `BETTER_AUTH_SECRET` lives only in local `.dev.vars` (gitignored) and Cloudflare `wrangler secret put BETTER_AUTH_SECRET` in production.

## Connecting & Signing In (Claude & ChatGPT Checklist)

1. Run D1 migrations remotely and deploy (`npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote`, set `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`, then `npm run deploy`).
2. **claude.ai / Claude Desktop:** Add custom connector `https://learn-mcp-step-04.<subdomain>.workers.dev/mcp` → browser opens `/login` → click *Create an account* (first sign-in creates your personal company with `admin` role) → click *Authorize* on `/consent` → test `create_note`, `list_notes`, and `list_company_members`.
3. **ChatGPT (custom MCP server):** Connect the same deployed `/mcp` URL → sign in with your account → test `create_note` and `list_notes` (only your own notes appear).

## Project Defence (Milestone 1 — Steps 1 to 4)

Defence video link: <!-- Paste your <=5 min walkthrough video link here (what works, one tool end-to-end, one tenant-isolation decision, one change you made) -->

## Practice questions (fill in on your own before opening Answers)

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... -->

## Reflection (fill in in your own words)

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
