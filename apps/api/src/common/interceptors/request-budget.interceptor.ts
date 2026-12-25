import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { defer, from, lastValueFrom, type Observable } from 'rxjs';
import { REQUEST_BUDGET_MS, runWithRequestBudget } from '../request-budget';

/** Runs the handler of a `@RequestBudget()` route under the request budget (#828). */
@Injectable()
export class RequestBudgetInterceptor implements NestInterceptor {
  /** Shortened in tests. */
  static limitMs = REQUEST_BUDGET_MS;

  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return defer(() =>
      from(runWithRequestBudget(RequestBudgetInterceptor.limitMs, () => lastValueFrom(next.handle(), { defaultValue: undefined }))),
    );
  }
}
