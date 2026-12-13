import { Readable } from 'stream';
import type {
  RawResponse,
  ResolvedAddress,
  SafeFetchTransport,
} from '../../src/oauth/ssrf/safe-fetch';

export interface FakeRoute {
  status?: number;
  headers?: Record<string, string>;
  /** Object → JSON; string or Buffer as is. */
  body?: unknown;
  /** Never answers (for timeouts). */
  hang?: boolean;
  /** Fails like a refused connection. */
  fail?: boolean;
}

/**
 * In-memory stand-in for the DNS and HTTPS transport behind the SSRF-safe
 * fetcher: routes by full URL, hosts resolve to `dns` (default: a public IP).
 */
export class FakeFetchTransport implements SafeFetchTransport {
  readonly routes = new Map<string, FakeRoute>();
  readonly dns = new Map<string, string[]>();
  readonly requests: Array<{ url: string; address: string }> = [];
  readonly lookups: string[] = [];

  route(url: string, route: FakeRoute): this {
    this.routes.set(url, route);
    return this;
  }

  json(url: string, body: unknown, headers: Record<string, string> = {}): this {
    return this.route(url, { status: 200, body, headers: { 'content-type': 'application/json', ...headers } });
  }

  resolve(host: string, ...addresses: string[]): this {
    this.dns.set(host, addresses);
    return this;
  }

  async lookup(hostname: string): Promise<ResolvedAddress[]> {
    this.lookups.push(hostname);
    const addresses = this.dns.get(hostname) ?? ['93.184.216.34'];
    if (addresses.length === 0) throw new Error('ENOTFOUND');
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  }

  async get(url: URL, address: ResolvedAddress, signal: AbortSignal): Promise<RawResponse> {
    this.requests.push({ url: url.toString(), address: address.address });
    const route = this.routes.get(url.toString());
    if (!route || route.fail) throw new Error('ECONNREFUSED');
    if (route.hang) {
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    const raw =
      route.body === undefined
        ? Buffer.alloc(0)
        : Buffer.isBuffer(route.body)
          ? route.body
          : Buffer.from(typeof route.body === 'string' ? route.body : JSON.stringify(route.body));
    const stream = Readable.from([raw]);
    return {
      status: route.status ?? 200,
      headers: Object.fromEntries(Object.entries(route.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      body: stream,
      destroy: () => stream.destroy(),
    };
  }
}
