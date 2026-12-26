import { http, HttpResponse } from 'msw';
import type { TokenBudget } from '../../types/aiUsage';
import { server } from '../mocks/server';

/** A person's daily AI budget as the API answers it, by default used up until midnight UTC of a day far ahead. */
export const aiBudget = (over: Partial<TokenBudget> = {}): TokenBudget => ({
  limit: 2_000_000,
  source: 'default',
  used: 2_000_000,
  remaining: 0,
  resetsAt: new Date(new Date().setUTCHours(24, 0, 0, 0)).toISOString(),
  warnAtPercent: 80,
  state: 'reached',
  ...over,
});

export const nearBudget = (over: Partial<TokenBudget> = {}): TokenBudget => aiBudget({ used: 1_720_000, remaining: 280_000, state: 'warning', ...over });

/** Serves the budget; `null` fails the read. Change `current` for the next answer; `reads` counts the requests. */
export function serveBudget(first: TokenBudget | null) {
  const served = { current: first, reads: 0 };
  server.use(
    http.get('*/api/ai-usage/me/budget', () => {
      served.reads += 1;
      return served.current ? HttpResponse.json({ data: served.current }) : HttpResponse.json({ message: 'Down' }, { status: 500 });
    }),
  );
  return served;
}
