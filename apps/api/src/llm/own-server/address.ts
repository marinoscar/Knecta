/**
 * The address of a model server of one's own (#1389). An administrator sets
 * it and a private address is the purpose, so private ranges are allowed.
 * Link-local addresses are not: cloud hosts serve their credentials there.
 *
 * The check stands where the connection is made, not only where the address is
 * saved: a name can resolve to another address each time.
 */
import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { ModelServerError } from './errors';

/** Link-local addresses, by themselves and inside the IPv6 forms that carry an IPv4 address. */
export const LINK_LOCAL = new BlockList();
LINK_LOCAL.addSubnet('169.254.0.0', 16, 'ipv4');
LINK_LOCAL.addSubnet('fe80::', 10, 'ipv6');
LINK_LOCAL.addSubnet('::ffff:169.254.0.0', 112, 'ipv6'); // IPv4-mapped
LINK_LOCAL.addSubnet('::169.254.0.0', 112, 'ipv6'); // IPv4-compatible
LINK_LOCAL.addSubnet('64:ff9b::169.254.0.0', 112, 'ipv6'); // NAT64
LINK_LOCAL.addSubnet('2002:a9fe::', 32, 'ipv6'); // 6to4
// Not link-local, but the same thing: where one cloud serves its credentials over IPv6
LINK_LOCAL.addAddress('fd00:ec2::254', 'ipv6');

/** Whether an IP address is refused; false for anything that is not one. */
export function isRefusedAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(ip);
  return family !== 0 && LINK_LOCAL.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

/**
 * Refuses a host that is a link-local address by number. `hostname` comes from
 * `URL`, which writes every numeric form of an IPv4 address (`0xa9fea9fe`,
 * `2852039166`, `0251.0376.…`) as four decimal numbers.
 */
export function assertHostAllowed(hostname: string): void {
  if (isRefusedAddress(hostname)) throw new ModelServerError('address_refused');
}

type LookupCallback = (error: Error | null, address?: string | LookupAddress[], family?: number) => void;

/**
 * The name lookup of the connection itself: what it returns is what is
 * connected to. One refused address among several refuses the name.
 */
export function checkedLookup(hostname: string, options: LookupAllOptions, callback: LookupCallback): void {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (addresses.length === 0 || addresses.some(({ address }) => isRefusedAddress(address))) {
      return callback(new ModelServerError(addresses.length === 0 ? 'host_not_found' : 'address_refused'));
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

export type BaseUrlProblem = 'not_a_url' | 'not_http' | 'has_credentials' | 'has_query' | 'link_local';

/** The address as it is stored, without a slash at the end, or what is wrong with it. */
export function readBaseUrl(value: string): { baseUrl: string } | { problem: BaseUrlProblem } {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return { problem: 'not_a_url' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { problem: 'not_http' };
  if (url.username || url.password) return { problem: 'has_credentials' };
  // `search` and `hash` are empty for a lone "?" or "#"
  if (/[?#]/.test(value)) return { problem: 'has_query' };
  if (isRefusedAddress(url.hostname)) return { problem: 'link_local' };
  return { baseUrl: `${url.origin}${url.pathname}`.replace(/\/+$/, '') };
}
