/**
 * CORS policy (MCP.1, #93).
 *
 * - OAuth discovery, token and revocation endpoints, and the MCP endpoint, are
 *   called by browser-based clients from other origins. They never use cookies
 *   (Bearer header or client credentials only), so any origin may call them,
 *   without credentials.
 * - Every other route allows, with credentials, only the application's own
 *   origin: the origin of `APP_URL`, or the origins listed in `CORS_ORIGIN`
 *   (one, or several separated by commas). A caller's origin is never
 *   reflected, and `*` is refused because it cannot go with credentials (#783).
 */

import { Logger } from '@nestjs/common';

export interface CorsOptionsLike {
  origin: boolean | string | string[];
  credentials?: boolean;
  methods?: string[];
  allowedHeaders?: string[];
  exposedHeaders?: string[];
  maxAge?: number;
}

const DISCOVERY_PREFIX = '/api/oauth/.well-known/';
const OPEN_POST_PATHS = new Set(['/api/oauth/token', '/api/oauth/revoke', '/api/oauth/register']);
const MCP_PATH = '/api/data-agent/mcp';

export type CorsPolicy = 'discovery' | 'oauth_post' | 'mcp' | 'default';

export function corsPolicyFor(url: string | undefined): CorsPolicy {
  const path = (url || '').split('?')[0].replace(/\/+$/, '') || '/';
  if (path.startsWith(DISCOVERY_PREFIX) || `${path}/`.startsWith(DISCOVERY_PREFIX)) {
    return 'discovery';
  }
  if (OPEN_POST_PATHS.has(path)) return 'oauth_post';
  if (path === MCP_PATH) return 'mcp';
  return 'default';
}

/** Same default as `app.appUrl` in `config/configuration.ts`. */
const DEFAULT_APP_URL = 'http://localhost:8319';

/** `scheme://host[:port]` of an http(s) address, or null when it is not one. */
function originOf(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export interface DefaultCorsOrigin {
  /** A fixed origin, a list of them, or `false`: no cross-origin caller. Never `true`. */
  origin: false | string | string[];
  /** Why a configured value was not used; logged once at start-up. */
  warnings: string[];
}

/**
 * Origins the credentialed (default) policy allows.
 *
 * `CORS_ORIGIN` wins when it holds at least one valid http(s) origin; `*` and
 * unreadable entries are left out with a warning. Otherwise the origin of
 * `APP_URL`; when that cannot be read either, nothing cross-origin is allowed.
 */
export function resolveDefaultCorsOrigin(
  corsOrigin: string | undefined = process.env.CORS_ORIGIN,
  appUrl: string | undefined = process.env.APP_URL,
): DefaultCorsOrigin {
  const warnings: string[] = [];
  const allowed: string[] = [];
  const entries = (corsOrigin ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  for (const entry of entries) {
    if (entry === '*') {
      warnings.push('CORS_ORIGIN "*" cannot be combined with credentials and is ignored');
      continue;
    }
    const origin = originOf(entry);
    if (!origin) {
      warnings.push('CORS_ORIGIN holds an entry that is not an http(s) origin; it is ignored');
      continue;
    }
    if (!allowed.includes(origin)) allowed.push(origin);
  }

  if (allowed.length > 0) {
    return { origin: allowed.length === 1 ? allowed[0] : allowed, warnings };
  }

  const appOrigin = originOf((appUrl ?? '').trim() || DEFAULT_APP_URL);
  if (!appOrigin) {
    warnings.push('APP_URL is not an http(s) address: no cross-origin request is allowed');
    return { origin: false, warnings };
  }
  if (entries.length > 0) {
    warnings.push(`CORS_ORIGIN has no usable origin: falling back to the origin of APP_URL (${appOrigin})`);
  }
  return { origin: appOrigin, warnings };
}

export function corsOptionsFor(
  url: string | undefined,
  defaultOrigin: string | undefined = process.env.CORS_ORIGIN,
  appUrl: string | undefined = process.env.APP_URL,
): CorsOptionsLike {
  switch (corsPolicyFor(url)) {
    case 'discovery':
      return { origin: '*', credentials: false, methods: ['GET'], maxAge: 600 };
    case 'oauth_post':
      return {
        origin: '*',
        credentials: false,
        methods: ['POST'],
        allowedHeaders: ['Content-Type', 'Authorization'],
        maxAge: 600,
      };
    case 'mcp':
      return {
        origin: '*',
        credentials: false,
        methods: ['GET', 'POST', 'DELETE'],
        allowedHeaders: [
          'Content-Type',
          'Authorization',
          'Accept',
          'Mcp-Session-Id',
          'Mcp-Protocol-Version',
          'Last-Event-ID',
        ],
        exposedHeaders: ['WWW-Authenticate', 'Mcp-Session-Id'],
        maxAge: 600,
      };
    default:
      return defaultCorsOptions(resolveDefaultCorsOrigin(defaultOrigin, appUrl).origin);
  }
}

function defaultCorsOptions(origin: false | string | string[]): CorsOptionsLike {
  // `false` turns CORS off for the request: no header at all, so no credentials either.
  return origin === false ? { origin: false } : { origin, credentials: true };
}

/**
 * Options for `app.enableCors(...)` / `@fastify/cors` (per-request delegator).
 * The default policy is resolved once, here, and its warnings logged once.
 */
export function buildCorsOptions(
  defaultOrigin: string | undefined = process.env.CORS_ORIGIN,
  appUrl: string | undefined = process.env.APP_URL,
  warn: (message: string) => void = (message) => new Logger('Cors').warn(message),
) {
  const resolved = resolveDefaultCorsOrigin(defaultOrigin, appUrl);
  resolved.warnings.forEach((message) => warn(message));
  const fallback = defaultCorsOptions(resolved.origin);
  return {
    delegator: (req: { url?: string }, cb: (err: Error | null, options: CorsOptionsLike) => void) =>
      cb(null, corsPolicyFor(req.url) === 'default' ? fallback : corsOptionsFor(req.url, defaultOrigin, appUrl)),
  };
}
