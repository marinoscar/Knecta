/**
 * Return-address matching for OAuth clients (MCP.2, #94).
 *
 * - Non-loopback URIs match only by exact string equality.
 * - Loopback URIs (RFC 8252 §7.3): `http://127.0.0.1:<port>/...`,
 *   `http://localhost:<port>/...` and `http://[::1]:<port>/...` match any port
 *   when the registered URI is loopback with the same scheme, host, path and query.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

export function isLoopbackRedirectUri(uri: string): boolean {
  const u = parse(uri);
  return !!u && u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
}

export function redirectUriMatches(registered: string, requested: string): boolean {
  if (!registered || !requested) return false;
  if (registered === requested) return true;

  if (!isLoopbackRedirectUri(registered) || !isLoopbackRedirectUri(requested)) {
    return false;
  }
  const r = parse(registered)!;
  const q = parse(requested)!;
  if (q.hash || q.username || q.password) return false;
  return (
    r.protocol === q.protocol &&
    r.hostname.toLowerCase() === q.hostname.toLowerCase() &&
    r.pathname === q.pathname &&
    r.search === q.search
  );
}

export function findMatchingRedirectUri(
  registered: readonly string[],
  requested: string | undefined | null,
): boolean {
  if (!requested) return false;
  return registered.some((r) => redirectUriMatches(r, requested));
}

/** Host shown on the consent page ("Will return to <host>"). */
export function redirectHost(uri: string): string {
  const u = parse(uri);
  return u ? u.host : uri;
}

/**
 * Why a return address may not be registered (dynamic registration, client
 * metadata documents and admin-created clients), or null when it may.
 *
 * - https with a host, or a loopback `http://` address (RFC 8252);
 * - no fragment and no credentials;
 * - when `hostAllowlist` is not empty, the address's host must be in it
 *   (loopback included: list `localhost` / `127.0.0.1` to allow local apps).
 */
export function redirectUriPolicyError(
  uri: unknown,
  hostAllowlist: readonly string[] = [],
): string | null {
  if (typeof uri !== 'string' || uri.length === 0 || uri.length > 2048) {
    return 'redirect_uris must be non-empty strings of at most 2048 characters';
  }
  const u = parse(uri);
  if (!u) return 'redirect_uris must be absolute URLs';
  if (u.hash || uri.includes('#')) return 'redirect_uris must not contain a fragment';
  if (u.username || u.password) return 'redirect_uris must not contain credentials';
  const loopback = isLoopbackRedirectUri(uri);
  if (u.protocol !== 'https:' && !loopback) {
    return 'redirect_uris must use https (or http on a loopback address)';
  }
  if (!u.hostname) return 'redirect_uris must have a host';
  if (hostAllowlist.length > 0) {
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!hostAllowlist.map((h) => h.toLowerCase()).includes(host)) {
      return `The return host ${host} is not allowed by the administrator`;
    }
  }
  return null;
}
