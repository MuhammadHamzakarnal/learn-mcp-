import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { createCimdFetcher } from "./cimd-fetch";

export interface AuthEnv {
  AUTH_DB: D1Database;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL?: string;
}

export interface MembershipContext {
  orgId: string;
  orgName: string;
  role: string;
}

const DEFAULT_LOCAL_URL = "http://localhost:8787";

/**
 * Ensures every newly created user gets a personal Stockroom customer company
 * with `admin` role on first sign-up/sign-in.
 */
async function ensurePersonalOrganization(
  db: D1Database,
  user: { id: string; name?: string | null; email: string },
): Promise<string> {
  const existing = await db
    .prepare("SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1")
    .bind(user.id)
    .first<{ organizationId: string }>();

  if (existing?.organizationId) {
    return existing.organizationId;
  }

  const orgId = `org_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const memberId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const displayName = user.name?.trim() || user.email.split("@")[0] || "Personal";
  const orgName = `${displayName}'s Company`;
  const slug = `personal-${user.id.slice(0, 8).toLowerCase()}-${crypto.randomUUID().slice(0, 6)}`;
  const now = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
      )
      .bind(orgId, orgName, slug, now),
    db
      .prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(memberId, orgId, user.id, "admin", now),
  ]);

  return orgId;
}

/**
 * Looks up the user's current membership and role in D1 on every request,
 * so a role change or removal takes effect immediately instead of waiting for token expiry.
 */
export async function resolveUserMembership(
  db: D1Database,
  userId: string,
  orgId: string,
): Promise<MembershipContext | null> {
  const row = await db
    .prepare(
      `SELECT m.organizationId AS orgId, m.role AS role, o.name AS orgName
       FROM member m
       INNER JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ? AND m.organizationId = ?
       LIMIT 1`,
    )
    .bind(userId, orgId)
    .first<MembershipContext>();

  return row ?? null;
}

export function resolveBaseUrl(authEnv: Pick<AuthEnv, "BETTER_AUTH_URL">, request?: Request): string {
  const configured = authEnv.BETTER_AUTH_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  if (request) {
    return new URL(request.url).origin;
  }
  return DEFAULT_LOCAL_URL;
}

/**
 * Creates a request-scoped Better Auth instance backed by Cloudflare D1 (`AUTH_DB`),
 * acting as both the OAuth 2.1 Authorization Server (`mcp()` + `jwt()` + `cimd()`)
 * and tenant/role store (`organization()`).
 */
export function createAuth(
  authEnv: AuthEnv,
  options?: {
    request?: Request;
    cimdFetch?: typeof fetch;
  },
) {
  const baseURL = resolveBaseUrl(authEnv, options?.request);
  const resource = `${baseURL}/mcp`;

  return betterAuth({
    baseURL,
    secret: authEnv.BETTER_AUTH_SECRET,
    // Better Auth natively detects a Cloudflare D1Database binding.
    database: authEnv.AUTH_DB,
    // Prevent Better Auth's standalone JWT /token route from colliding with OAuth access tokens.
    disabledPaths: ["/token"],
    emailAndPassword: {
      enabled: true,
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await ensurePersonalOrganization(authEnv.AUTH_DB, user);
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const activeOrg = (session as Record<string, unknown>).activeOrganizationId;
            if (typeof activeOrg === "string" && activeOrg.length > 0) {
              return { data: session };
            }
            const firstMembership = await authEnv.AUTH_DB
              .prepare(
                "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
              )
              .bind(session.userId)
              .first<{ organizationId: string }>();

            if (firstMembership?.organizationId) {
              return {
                data: {
                  ...session,
                  activeOrganizationId: firstMembership.organizationId,
                },
              };
            }
            return { data: session };
          },
        },
      },
    },
    plugins: [
      // Supplies JWKS + asymmetric signing keys required by @better-auth/mcp.
      jwt({
        disableSettingJwtHeader: true,
      }),
      // Every user belongs to a company (tenant) with a role (`member` or `admin`).
      organization({
        allowUserToCreateOrganization: true,
      }),
      // Acts as the OAuth 2.1 AS + serves /.well-known/oauth-protected-resource/mcp.
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource,
        // Keep Dynamic Client Registration enabled as fallback alongside CIMD.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        scopes: ["openid", "profile", "email", "offline_access"],
        customAccessTokenClaims: async ({ user }) => {
          if (!user?.id) {
            return {};
          }
          const membership = await authEnv.AUTH_DB
            .prepare(
              "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
            )
            .bind(user.id)
            .first<{ organizationId: string }>();

          if (membership?.organizationId) {
            return { orgId: membership.organizationId };
          }
          const personalOrgId = await ensurePersonalOrganization(authEnv.AUTH_DB, user);
          return { orgId: personalOrgId };
        },
      }),
      // Preferred 2026-07-28 client identification via Client ID Metadata Documents.
      cimd({
        fetchClientMetadataResource: createCimdFetcher(options?.cimdFetch),
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
}

// Note: keep Better Auth instantiation strictly inside `createAuth(env)` per request
// so module evaluation never triggers D1 initialization outside a request context.
