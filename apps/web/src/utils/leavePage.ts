// Leaving the app for another site (an OAuth client's redirect URI). One
// function so tests can replace it, and so a script URL is never followed.

const UNSAFE_SCHEME = /^\s*(javascript|data|vbscript):/i;

/** Send the browser to `url`; returns false (and stays) for a script or data URL. */
export function leavePage(url: string): boolean {
  if (UNSAFE_SCHEME.test(url)) return false;
  window.location.assign(url);
  return true;
}
