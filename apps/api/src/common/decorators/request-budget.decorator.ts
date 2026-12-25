import { applyDecorators, SetMetadata, UseInterceptors } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { RequestBudgetInterceptor } from '../interceptors/request-budget.interceptor';

export const REQUEST_BUDGET_KEY = 'requestBudget';

/**
 * A route that waits for a warehouse or a model (#828): it answers 504
 * `REQUEST_TIMED_OUT` before the proxy gives up. Its writes go through
 * `commitWithinBudget` (common/request-budget.ts).
 * test/architecture/request-budget-routes.spec.ts names a route that needs it.
 */
export function RequestBudget() {
  return applyDecorators(
    SetMetadata(REQUEST_BUDGET_KEY, true),
    UseInterceptors(RequestBudgetInterceptor),
    ApiResponse({
      status: 504,
      description: '`REQUEST_TIMED_OUT`: the request took longer than 50 seconds and was stopped. Nothing was changed.',
    }),
  );
}
