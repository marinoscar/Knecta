import { HttpException, HttpStatus } from '@nestjs/common';

export const TOKEN_BUDGET_EXCEEDED = 'TOKEN_BUDGET_EXCEEDED';

/** For the 429 of a route that starts model calls, in the API reference. */
export const TOKEN_BUDGET_429 =
  'TOKEN_BUDGET_EXCEEDED (details: { limit, used, resetsAt }; Retry-After): your daily AI budget is used up. No model was called and nothing was created';

export interface TokenBudgetDetails {
  limit: number;
  used: number;
  /** The next 00:00:00 UTC, ISO. */
  resetsAt: string;
}

/** A person reached their daily token cap (#991): 429 with `Retry-After`. */
export class TokenBudgetExceededException extends HttpException {
  /** Sent as `Retry-After` by the exception filter. */
  readonly retryAfterSeconds: number;

  constructor(readonly details: TokenBudgetDetails, now = new Date()) {
    super(
      {
        code: TOKEN_BUDGET_EXCEEDED,
        message: "You reached today's AI budget. You can try again at 12:00 AM UTC.",
        details,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    this.retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(details.resetsAt) - now.getTime()) / 1000));
  }
}
