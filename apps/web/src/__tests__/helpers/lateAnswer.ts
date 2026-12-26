import { vi } from 'vitest';

/**
 * How many state changes React is asked for while `run` runs, after a component is gone.
 *
 * React 18 says nothing about a state change after the unmount, but it reads
 * `window.event` for every one that is made outside an update of its own. That
 * read is what throws "window is not defined" when a request settles once the
 * test environment is gone. Mount nothing while `run` runs: its changes count too.
 */
export async function stateChangesDuring(run: () => Promise<unknown>): Promise<number> {
  const readEvent = vi.fn(() => undefined);
  Object.defineProperty(window, 'event', { configurable: true, get: readEvent });
  try {
    await run();
  } finally {
    Reflect.deleteProperty(window, 'event');
  }
  return readEvent.mock.calls.length;
}

/** A request that stays open until the test answers it. */
export function heldAnswer() {
  let give: (response: Response) => void = () => undefined;
  const held = new Promise<Response>((resolve) => {
    give = resolve;
  });
  return {
    held,
    /** Answers, and waits until fetch and the API client have passed it on. */
    answer: async (response: Response) => {
      give(response);
      await new Promise((done) => setTimeout(done, 50));
    },
  };
}
