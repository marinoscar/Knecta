import { setAiBudgetGate } from '../../src/ai-usage/ai-usage-context';
import { TokenBudgetExceededException } from '../../src/ai-usage/token-budget.exception';

export const budgetExceeded = () => new TokenBudgetExceededException({ limit: 1000, used: 1200, resetsAt: '2099-01-02T00:00:00.000Z' });

/** Everyone reaches their daily cap after `allowed` more checks (#991). Undo with `setAiBudgetGate(null)`. */
export function capReached(allowed = 0) {
  const gate = jest.fn(async (_userId: string) => {
    if (gate.mock.calls.length > allowed) throw budgetExceeded();
  });
  setAiBudgetGate(gate);
  return gate;
}
