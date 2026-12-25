import { HttpException, HttpStatus } from '@nestjs/common';

export const TOKEN_BUDGET_EXCEEDED = 'TOKEN_BUDGET_EXCEEDED';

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
