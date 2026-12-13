// Where to send the person after sign-in. Only a same-origin path is ever
// accepted: it must start with one `/`, never `//` or `/\` (which a browser
// reads as another host), and hold no control character or whitespace
// (browsers strip a tab or newline, so `/\t/evil.example` would become
// `//evil.example`).

/** The session storage key the sign-in round trip carries the return path in. */
export const AUTH_RETURN_URL_KEY = 'auth_return_url';

/** `value` if it is a safe same-origin path, else `null`. */
export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null;
  if (value[0] !== '/') return null;
  if (value[1] === '/' || value[1] === '\\') return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- \u007f\\]/.test(value)) return null;
  return value;
}

/** Store the path to come back to after sign-in; an unsafe path is not stored. */
export function storeReturnPath(path: string): void {
  const safe = safeReturnPath(path);
  if (safe) sessionStorage.setItem(AUTH_RETURN_URL_KEY, safe);
}

/** The stored return path if it is safe, without removing it. */
export function peekReturnPath(): string | null {
  return safeReturnPath(sessionStorage.getItem(AUTH_RETURN_URL_KEY));
}

/** The stored return path (`/` when none or unsafe), removing it. */
export function takeReturnPath(): string {
  const safe = peekReturnPath();
  sessionStorage.removeItem(AUTH_RETURN_URL_KEY);
  return safe ?? '/';
}
