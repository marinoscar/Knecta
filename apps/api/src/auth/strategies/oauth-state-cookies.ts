import { hkdfSync } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';

/**
 * State cookies of the single sign-on round trip (issue #783).
 *
 * The API keeps no server session, so the `state` (and, for Microsoft, the
 * `nonce`) of an authorization request is kept in a short-lived cookie in the
 * browser that started it, and compared when the provider calls back. A
 * callback in a browser that did not start the request has no cookie and is
 * refused: that is the protection against sign-in CSRF.
 *
 * Passport strategies expect Express-style `req.cookies`, `res.cookie()` and
 * `res.clearCookie()`. The OAuth guards hand Passport the raw Node objects, so
 * this module gives the strategies the small part of that interface they use.
 *
 * Nothing here logs: a state, a nonce or a cookie value never reaches a log.
 */

/** How long a sign-in may take between the redirect and the callback. */
export const OAUTH_STATE_LIFETIME_SECONDS = 10 * 60;

/** The part of an Express response the strategies use to keep their state. */
export interface OAuthStateCookieResponse {
  cookie(name: string, value: unknown, options?: { maxAge?: number }): void;
  clearCookie(name: string): void;
}

export interface OAuthStateCookieOptions {
  /** Cookie path: the provider's own routes, e.g. `/api/auth/microsoft`. */
  path: string;
  /** Send the cookie over HTTPS only (production). */
  secure: boolean;
}

/** A Fastify reply, as far as this module needs it. */
interface ReplyLike {
  header(name: string, value: string): unknown;
}

type RawRequest = IncomingMessage & { cookies?: Record<string, string> };

const COOKIE_NAME = /^[A-Za-z0-9._-]{1,1024}$/;

const responses = new WeakMap<object, OAuthStateCookieResponse>();
const cleared = new WeakSet<object>();

/** Cookies of a request by name. Values are left as sent. */
export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    if (!name || Object.prototype.hasOwnProperty.call(cookies, name)) continue;
    cookies[name] = part.slice(eq + 1).trim();
  }
  return cookies;
}

function appendSetCookie(raw: ServerResponse, cookie: string): void {
  if (raw.headersSent) return;
  const existing = raw.getHeader('Set-Cookie');
  const list = existing === undefined ? [] : Array.isArray(existing) ? existing : [String(existing)];
  raw.setHeader('Set-Cookie', [...list, cookie]);
}

/**
 * Prepares a raw request and response for a strategy that keeps its state in
 * cookies: fills `req.cookies` and returns the response to pass to Passport as
 * the `response` option.
 *
 * A cookie is written to the raw response (Passport ends the first leg itself,
 * with a redirect on the raw response) and to the Fastify reply (the callback
 * leg is answered through Fastify, whose own Set-Cookie headers replace the raw
 * ones).
 */
export function prepareOAuthStateCookies(
  rawRequest: RawRequest,
  rawResponse: ServerResponse,
  reply: ReplyLike | undefined,
  options: OAuthStateCookieOptions,
): OAuthStateCookieResponse {
  if (!rawRequest.cookies) {
    rawRequest.cookies = parseCookieHeader(rawRequest.headers?.cookie);
  }

  const attributes = `Path=${options.path}; HttpOnly; SameSite=Lax${options.secure ? '; Secure' : ''}`;
  const write = (cookie: string) => {
    appendSetCookie(rawResponse, cookie);
    if (reply && (reply as unknown) !== rawResponse) reply.header('Set-Cookie', cookie);
  };
  const checkName = (name: string) => {
    if (!COOKIE_NAME.test(name)) throw new Error('Invalid state cookie name');
  };

  const response: OAuthStateCookieResponse = {
    cookie(name, value, cookieOptions) {
      checkName(name);
      // Express convention: maxAge is in milliseconds.
      const maxAgeMs = cookieOptions?.maxAge ?? OAUTH_STATE_LIFETIME_SECONDS * 1000;
      const maxAge = Math.max(1, Math.floor(maxAgeMs / 1000));
      write(`${name}=${encodeURIComponent(String(value))}; Max-Age=${maxAge}; ${attributes}`);
    },
    clearCookie(name) {
      checkName(name);
      cleared.add(rawRequest);
      write(`${name}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${attributes}`);
    },
  };

  responses.set(rawRequest, response);
  return response;
}

/** The state cookie response prepared for a request, if a guard prepared one. */
export function oauthStateCookieResponseFor(request: object): OAuthStateCookieResponse | undefined {
  return responses.get(request);
}

/**
 * Whether a callback had the state of a sign-in this browser started. Both
 * strategies clear a state cookie on a callback at one moment only: when the
 * `state` of the callback names it. So this says what they decided; it never
 * decides anything.
 */
export function oauthStateWasAccepted(rawRequest: object): boolean {
  return cleared.has(rawRequest);
}

/**
 * Derives a key for one purpose from an existing secret (HKDF-SHA256), as
 * `length` printable characters. The secret itself is never used as a key.
 */
export function deriveCookieKey(secret: string, purpose: string, length: number): string {
  if (!secret) throw new Error('A secret is required to protect sign-in state cookies');
  const bytes = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), purpose, Math.ceil((length * 3) / 4)));
  return bytes.toString('base64').slice(0, length);
}
