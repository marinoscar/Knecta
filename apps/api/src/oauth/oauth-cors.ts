/**
 * CORS policy (MCP.1, #93).
 *
 * - OAuth discovery, token and revocation endpoints, and the MCP endpoint, are
 *   called by browser-based clients from other origins. They never use cookies
 *   (Bearer header or client credentials only), so any origin may call them,
 *   without credentials.
 * - Every other route keeps the application's same-origin policy
 *   (`CORS_ORIGIN`, credentials allowed).
 */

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

export function corsOptionsFor(
  url: string | undefined,
  defaultOrigin: string | undefined = process.env.CORS_ORIGIN,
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
      return { origin: defaultOrigin || true, credentials: true };
  }
}

/** Options for `app.enableCors(...)` / `@fastify/cors` (per-request delegator). */
export function buildCorsOptions(defaultOrigin: string | undefined = process.env.CORS_ORIGIN) {
  return {
    delegator: (req: { url?: string }, cb: (err: Error | null, options: CorsOptionsLike) => void) =>
      cb(null, corsOptionsFor(req.url, defaultOrigin)),
  };
}
