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
