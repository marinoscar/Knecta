import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { defer, from, lastValueFrom, type Observable } from 'rxjs';
import { startAiUsage } from '../../ai-usage/ai-usage-context';

/**
 * Runs a request of the business layer as the signed-in person (#990). A write
 * embeds the concepts it changed, and a read embeds the layer again when the
 * last projection failed: both are `ontology_build`, counted but never refused
 * at the daily cap (#991), so concepts stay open to read and edit. A handler
 * that calls a model for something else starts its own context, which is checked.
 */
@Injectable()
export class BusinessUsageInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest();
    const user = request.requestUser ?? request.user;
    return defer(() =>
      from(
        startAiUsage(
          { userId: user?.id ?? null, feature: 'ontology_build', sourceType: 'ontology', sourceId: request.params?.id, countOnly: true },
          () => lastValueFrom(next.handle(), { defaultValue: undefined }),
        ),
      ),
    );
  }
}
