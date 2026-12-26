/**
 * The refusal of the API when a person has used today's AI budget (AIU.12,
 * #999): 429 `TOKEN_BUDGET_EXCEEDED`. The API client throws it for every
 * command, before the command reads the answer, a stream or a file.
 */

export const TOKEN_BUDGET_EXCEEDED = 'TOKEN_BUDGET_EXCEEDED';

export interface TokenBudgetRefusal {
  limit: number;
  used: number;
  /** The next 00:00:00 UTC, ISO. */
  resetsAt: string;
}

export class TokenBudgetExceededError extends Error {
  readonly code = TOKEN_BUDGET_EXCEEDED;

  constructor(message: string) {
    super(message);
    this.name = 'TokenBudgetExceededError';
  }
}

/** "2 h 14 min", "14 min" or "2 h"; a started minute counts as a whole one. */
function timeLeft(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  return [hours > 0 ? `${hours} h` : '', minutes % 60 > 0 ? `${minutes % 60} min` : ''].filter(Boolean).join(' ');
}

/** "12:00 AM UTC, in 2 h 14 min"; without the time left once it has passed. */
export function resetText(resetsAt: string, now: number = Date.now()): string {
  const at = new Date(resetsAt);
  const clock = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).replace(/\s/g, ' ');
  const left = at.getTime() - now;
  return `${clock} UTC${left > 0 ? `, in ${timeLeft(left)}` : ''}`;
}

/** The two lines a refused person reads. */
export function refusalText(refusal: TokenBudgetRefusal, now: number = Date.now()): string {
  const count = (n: number): string => n.toLocaleString('en-US');
  return (
    `Daily AI budget reached (${count(refusal.used)} of ${count(refusal.limit)} tokens).\n` +
    `You can try again at ${resetText(refusal.resetsAt, now)}.`
  );
}

function isRefusal(details: unknown): details is TokenBudgetRefusal {
  const d = details as Partial<TokenBudgetRefusal> | null | undefined;
  return typeof d?.limit === 'number' && typeof d.used === 'number' && !Number.isNaN(Date.parse(String(d.resetsAt)));
}

/** Throws when `response` is the refusal. Any other answer, another 429 included, is left unread. */
export async function throwIfOverBudget(response: Response): Promise<void> {
  if (response.status !== 429) return;
  let body: { code?: string; message?: string; details?: unknown } | null;
  try {
    body = (await response.clone().json()) as typeof body;
  } catch {
    return; // not JSON
  }
  if (body?.code !== TOKEN_BUDGET_EXCEEDED) return;
  throw new TokenBudgetExceededError(
    isRefusal(body.details) ? refusalText(body.details) : body.message || "You reached today's AI budget."
  );
}
