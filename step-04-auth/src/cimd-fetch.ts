import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Rejects loopback, local, and private IP literal hostnames to prevent SSRF
 * when Better Auth's CIMD plugin fetches external client_id metadata URLs.
 */
function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  // IPv6 loopback, unspecified, link-local, unique-local
  if (
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd")
  ) {
    return true;
  }

  // IPv4 literal check (RFC 6890 private / loopback / link-local / CGNAT)
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4Match) {
    return false;
  }

  const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;

  return false;
}

/**
 * Creates a Workers-compatible Client ID Metadata Document fetcher.
 * Uses `redirect: "manual"`, refuses all HTTP redirects (301, 302, 303, 307, 308),
 * and passes through `304 Not Modified` so `@better-auth/cimd` can revalidate cached documents with `If-None-Match`.
 */
export function createCimdFetcher(
  baseFetch: typeof fetch = fetch,
): ClientMetadataResourceFetch {
  return async (input, init) => {
    const request = new Request(input, {
      ...init,
      redirect: "manual",
    });
    const url = new URL(request.url);

    if (url.protocol !== "https:") {
      throw new TypeError("CIMD metadata URL must use HTTPS.");
    }
    if (url.username || url.password) {
      throw new TypeError("CIMD metadata URL must not contain credentials.");
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      throw new TypeError("CIMD metadata fetch supports only GET and HEAD.");
    }
    if (isBlockedHost(url.hostname)) {
      throw new TypeError(`CIMD metadata host "${url.hostname}" is not public-routable.`);
    }

    const response = await baseFetch(request, { redirect: "manual" });

    // Revalidation with If-None-Match relies on 304 Not Modified passing through untouched.
    if (response.status === 304) {
      return response;
    }

    if (
      REDIRECT_STATUSES.has(response.status) ||
      (response.status >= 300 && response.status < 400)
    ) {
      throw new Error(
        `CIMD metadata fetch refused redirect status ${response.status} for ${url.origin}${url.pathname}.`,
      );
    }

    return response;
  };
}
