import type { ServerResponse } from 'http';

/**
 * The HTTP responses that carry an answer of this process (the web stream and
 * MCP `ask_question`). A drain (#1405) waits until each is sent, so that a
 * process does not exit with the end of an answer still in its hands.
 */
let open = 0;

export function countAnswerResponse(response: ServerResponse | undefined): void {
  // Not a real response: nothing to wait for
  if (typeof response?.once !== 'function' || response.writableFinished || response.destroyed) return;
  open += 1;
  response.once('close', () => (open -= 1));
}

export const openAnswerResponses = (): number => open;
