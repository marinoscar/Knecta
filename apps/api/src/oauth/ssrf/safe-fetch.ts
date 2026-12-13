import { lookup as dnsLookup } from 'dns/promises';
import { request as httpsRequest } from 'https';
import type { IncomingHttpHeaders } from 'http';
import { isPublicIpAddress } from './ip-address.util';

/**
 * Server-side fetch of a client metadata document or JWKS (MCP.5, #97) with
 * SSRF protection:
 * - https only, no credentials in the URL;
 * - every hop's host is resolved first and refused when any address is
 *   private, loopback, link-local, unique-local or otherwise reserved; the
 *   connection is pinned to the checked address (no DNS rebinding);
 * - at most `maxRedirects` redirects, each re-checked;
 * - one overall timeout and a body size cap.
 */

export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Buffer | string>;
  destroy(): void;
}

export interface SafeFetchTransport {
  /** Resolve every address of a host name. */
  lookup(hostname: string): Promise<ResolvedAddress[]>;
  /** GET `url`, connecting to `address` (already checked). */
  get(url: URL, address: ResolvedAddress, signal: AbortSignal): Promise<RawResponse>;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  accept?: string;
}

export interface SafeFetchResult {
  url: string;
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export type SafeFetchErrorCode =
  | 'invalid_url'
  | 'not_https'
  | 'blocked_address'
  | 'dns_failed'
  | 'too_many_redirects'
  | 'timeout'
  | 'too_large'
  | 'http_error'
  | 'invalid_json'
  | 'network_error';

export class SafeFetchError extends Error {
  constructor(
    public readonly code: SafeFetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SafeFetchError';
  }
}

export const SAFE_FETCH_DEFAULTS = {
  timeoutMs: 5000,
  maxBytes: 64 * 1024,
  maxRedirects: 3,
} as const;

/** Node's DNS and HTTPS, with the connection pinned to the checked address. */
export const nodeSafeFetchTransport: SafeFetchTransport = {
  async lookup(hostname) {
    const results = await dnsLookup(hostname, { all: true, verbatim: true });
    return results.map((r) => ({ address: r.address, family: r.family }));
  },
  get(url, address, signal) {
    return new Promise<RawResponse>((resolve, reject) => {
      const req = httpsRequest(
        {
          protocol: 'https:',
          hostname: url.hostname.replace(/^\[|\]$/g, ''),
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          servername: isIpLiteral(url.hostname) ? undefined : url.hostname,
          headers: { Accept: 'application/json', 'User-Agent': 'Knecta-OAuth/1.0' },
          signal,
          // Pin the connection to the address that passed the check.
          lookup: ((_host: string, options: any, cb: any) => {
            if (options && options.all) cb(null, [address]);
            else cb(null, address.address, address.family);
          }) as any,
        },
        (res) => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: res,
            destroy: () => res.destroy(),
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  },
};

function isIpLiteral(hostname: string): boolean {
  return /^\[.*\]$/.test(hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(hostname);
}

/** Check a URL before any network access. */
export function assertFetchableUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = typeof raw === 'string' ? new URL(raw) : raw;
  } catch {
    throw new SafeFetchError('invalid_url', 'The address is not a valid URL');
  }
  if (url.protocol !== 'https:') throw new SafeFetchError('not_https', 'Only https addresses are fetched');
  if (url.username || url.password) {
    throw new SafeFetchError('invalid_url', 'Credentials in the address are not allowed');
  }
  const host = url.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost')) {
    throw new SafeFetchError('blocked_address', 'The address points to this machine');
  }
  return url;
}

async function resolvePublic(
  url: URL,
  transport: SafeFetchTransport,
): Promise<ResolvedAddress> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: ResolvedAddress[];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) {
    addresses = [{ address: host, family: host.includes(':') ? 6 : 4 }];
  } else {
    try {
      addresses = await transport.lookup(host);
    } catch {
      throw new SafeFetchError('dns_failed', 'The host name could not be resolved');
    }
  }
  if (!addresses.length) throw new SafeFetchError('dns_failed', 'The host name has no address');
  // Refuse when ANY address is not public: an attacker controls which one is used.
  if (addresses.some((a) => !isPublicIpAddress(a.address))) {
    throw new SafeFetchError('blocked_address', 'The address resolves to a private or reserved network');
  }
  return addresses[0];
}

async function readCapped(res: RawResponse, maxBytes: number): Promise<Buffer> {
  const declared = Number(res.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    res.destroy();
    throw new SafeFetchError('too_large', 'The document is too large');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    size += buf.length;
    if (size > maxBytes) {
      res.destroy();
      throw new SafeFetchError('too_large', 'The document is too large');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * GET an https URL under the SSRF rules. Answers only 2xx after following at
 * most `maxRedirects` redirects; anything else throws SafeFetchError.
 */
export async function safeFetch(
  rawUrl: string,
  transport: SafeFetchTransport = nodeSafeFetchTransport,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? SAFE_FETCH_DEFAULTS.timeoutMs;
  const maxBytes = options.maxBytes ?? SAFE_FETCH_DEFAULTS.maxBytes;
  const maxRedirects = options.maxRedirects ?? SAFE_FETCH_DEFAULTS.maxRedirects;

  const controller = new AbortController();
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new SafeFetchError('timeout', 'The document took too long to fetch'));
    }, timeoutMs);
  });

  const run = async (): Promise<SafeFetchResult> => {
    let url = assertFetchableUrl(rawUrl);
    for (let hop = 0; ; hop++) {
      const address = await resolvePublic(url, transport);
      let res: RawResponse;
      try {
        res = await transport.get(url, address, controller.signal);
      } catch (error) {
        if (error instanceof SafeFetchError) throw error;
        if (timedOut) throw new SafeFetchError('timeout', 'The document took too long to fetch');
        throw new SafeFetchError('network_error', 'The document could not be fetched');
      }

      if (res.status >= 300 && res.status < 400 && res.headers.location) {
        res.destroy();
        if (hop >= maxRedirects) {
          throw new SafeFetchError('too_many_redirects', 'Too many redirects');
        }
        let next: URL;
        try {
          next = new URL(String(res.headers.location), url);
        } catch {
          throw new SafeFetchError('invalid_url', 'The redirect address is not valid');
        }
        url = assertFetchableUrl(next);
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        res.destroy();
        throw new SafeFetchError('http_error', `The server answered ${res.status}`);
      }
      const body = await readCapped(res, maxBytes);
      return { url: url.toString(), status: res.status, headers: res.headers, body };
    }
  };

  try {
    return await Promise.race([run(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** safeFetch + JSON.parse (object documents only). */
export async function safeFetchJson(
  rawUrl: string,
  transport: SafeFetchTransport = nodeSafeFetchTransport,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult & { json: Record<string, unknown> }> {
  const result = await safeFetch(rawUrl, transport, options);
  let json: unknown;
  try {
    json = JSON.parse(result.body.toString('utf8'));
  } catch {
    throw new SafeFetchError('invalid_json', 'The document is not valid JSON');
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new SafeFetchError('invalid_json', 'The document is not a JSON object');
  }
  return { ...result, json: json as Record<string, unknown> };
}

/**
 * Cache lifetime from HTTP cache headers, clamped to [minMs, maxMs]. No
 * header, `no-store`, `no-cache` or `max-age=0` → the minimum.
 */
export function cacheLifetimeMs(
  headers: IncomingHttpHeaders,
  minMs: number,
  maxMs: number,
  now: number = Date.now(),
): number {
  const clamp = (ms: number) => Math.min(maxMs, Math.max(minMs, ms));
  const cc = String(headers['cache-control'] ?? '').toLowerCase();
  if (/(^|,)\s*(no-store|no-cache)\b/.test(cc)) return minMs;
  const sMax = /s-maxage\s*=\s*"?(\d+)/.exec(cc);
  const max = /(?:^|[,\s])max-age\s*=\s*"?(\d+)/.exec(cc);
  const seconds = sMax ? Number(sMax[1]) : max ? Number(max[1]) : undefined;
  if (seconds !== undefined && Number.isFinite(seconds)) {
    const age = Number(headers['age']) || 0;
    return clamp((seconds - age) * 1000);
  }
  const expires = headers['expires'] ? Date.parse(String(headers['expires'])) : NaN;
  if (Number.isFinite(expires)) return clamp(expires - now);
  return minMs;
}
