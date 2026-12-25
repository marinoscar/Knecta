/**
 * Where the browser goes after a single sign-on or a test sign-in: the web page
 * `/auth/callback`, with the access token in the fragment (issue #880).
 *
 * A browser never sends a fragment to a server, so no proxy or access log can
 * record the token; a query would be in every request line. The web page
 * (`AuthCallbackPage`) and the CLI (`app auth test-login`) read it: change them
 * together. The address holds a token, so never log it.
 */
export function signInRedirectUrl(
  appUrl: string | undefined,
  tokens: { accessToken: string; expiresIn: number },
): string {
  const url = new URL('/auth/callback', appUrl);
  url.hash = new URLSearchParams({
    token: tokens.accessToken,
    expiresIn: String(tokens.expiresIn),
  }).toString();
  return url.toString();
}
