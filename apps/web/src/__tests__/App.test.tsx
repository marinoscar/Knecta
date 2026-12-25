import { StrictMode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { render } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { browserWindow } from './utils/browserWindow';
import App from '../App';

describe('App', () => {
  it('renders without crashing and shows login page initially', async () => {
    render(
      <BrowserRouter>
        <App />
      </BrowserRouter>
    );

    // Wait for lazy loaded component to render
    // The App will make an API call to check auth, MSW will handle it
    await waitFor(
      () => {
        // Should either show login page or home page depending on mock auth state
        // The home page shows a notification banner while dashboard loads
        // queryAll: the brand appears more than once (the logo and the page heading).
        const matches = [/Enable notifications/i, /sign in/i, /Knecta/i].flatMap((text) => screen.queryAllByText(text));
        expect(matches.length).toBeGreaterThan(0);
      },
      { timeout: 5000 }
    );
  });

  // Issue #880: no request of the whole app goes out while the address still holds the access token.
  it('takes the access token out of the address before the first request', async () => {
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((...args) => {
      seen.push(`${String(args[0])} at ${document.location.href}`);
      return realFetch(...args);
    });
    window.history.pushState(null, '', '/auth/callback#token=secret-880&expiresIn=900');

    try {
      const { unmount } = render(
        <StrictMode>
          <BrowserRouter window={browserWindow}>
            <App />
          </BrowserRouter>
        </StrictMode>
      );
      await waitFor(() => expect(seen.some((s) => s.includes('/auth/me'))).toBe(true), { timeout: 5000 });
      await waitFor(() => expect(document.location.pathname).not.toBe('/auth/callback'), { timeout: 5000 });

      expect(seen.some((s) => s.includes('/auth/providers'))).toBe(true);
      expect(seen.filter((s) => s.includes('secret-880'))).toEqual([]);
      expect(document.location.href + JSON.stringify(window.history.state)).not.toContain('secret-880');
      unmount();
    } finally {
      spy.mockRestore();
      window.history.replaceState(null, '', '/');
    }
  });
});
