import { vi } from 'vitest';

/**
 * Make `window.matchMedia` answer width queries as a window `width` px wide
 * (MUI's `up`/`down` produce `(min-width:600px)` / `(max-width:599.95px)`).
 * Every other query (prefers-color-scheme) is false. Returns a restore function.
 */
export function mockViewportWidth(width: number): () => void {
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => {
    const mins = [...query.matchAll(/min-width:\s*([\d.]+)px/g)].map((m) => Number(m[1]));
    const maxes = [...query.matchAll(/max-width:\s*([\d.]+)px/g)].map((m) => Number(m[1]));
    const isWidthQuery = mins.length + maxes.length > 0;
    const matches = isWidthQuery && mins.every((min) => width >= min) && maxes.every((max) => width <= max);
    return {
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };
  }) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = original;
  };
}
