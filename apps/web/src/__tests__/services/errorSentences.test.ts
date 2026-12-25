import { describe, it, expect } from 'vitest';

// No screen shows the browser's text or a bare "request failed" (#815).

const sources = import.meta.glob<string>(['../../**/*.{ts,tsx}', '!../../__tests__/**', '!../../**/*.{test,spec}.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const FORBIDDEN = ['Failed to fetch', 'Network error', 'network error', 'Load failed', 'Request failed', 'Stream failed'];

describe('user-facing request errors', () => {
  it('reads the sources of the app', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(200);
    expect(Object.keys(sources)).toContain('../../services/http.ts');
  });

  it.each(FORBIDDEN)('no source says "%s"', (text) => {
    expect(Object.entries(sources).filter(([, code]) => code.includes(text)).map(([path]) => path)).toEqual([]);
  });
});
