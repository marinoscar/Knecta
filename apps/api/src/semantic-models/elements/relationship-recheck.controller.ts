import { Controller, Headers, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { parseModelVersion } from './semantic-model-elements.service';
import { RelationshipRecheckService } from './relationship-recheck.service';
import { MetricRecheckService } from './metric-recheck.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { RecheckResultSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/** SMQ.13 (#321): run the proof of one relationship again; #563: or the checks of one metric. */
@ApiTag('MODEL_ELEMENTS')
@Controller('semantic-models/:id/elements')
export class RelationshipRecheckController {
  constructor(
    private readonly service: RelationshipRecheckService,
    private readonly metrics: MetricRecheckService,
  ) {}

  @Post(':elementId/recheck')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Check one relationship or metric again',
    description:
      'For a relationship: runs the proof (target unique, join probe, containment and orphans, better than a decoy column, dense integer guard) on the relationship as it is stored now, read-only against the warehouse. Updates the check status, reason code and evidence (counts and ratios only) and the cardinality in the Knecta extension; never moves the relationship in or out of the model and never changes a review decision. A statement that cannot run gives `inconclusive`. ' +
      'For a metric: rewrites the formula to its portable form (`AGG(x) FILTER (WHERE c)` to `AGG(CASE WHEN c THEN x END)`), runs the checks of generation, then a read-only dry run. After a dry run that passed, rows are counted: a join that repeats rows of the dataset the metric measures is `failed` with `fan_out`, and a text the formula filters on that its column does not hold is `inconclusive` with `filter_value_unknown`. Updates the check status, reason code and evidence (outcomes, names, counts and timings only), and stores the portable formula when that is what passed; never moves the metric in or out of the model and never changes a review decision. A recorded `dry_run_failed` is lifted only by a dry run that ran. ' +
      'Requires `semantic_models:write`; audited `semantic_model.relationship_rechecked` or `semantic_model.metric_rechecked`.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The model version (`modelVersion`) the request is based on. 409 MODEL_VERSION_STALE when it is no longer current, 428 when absent.',
  })
  @ApiData(RecheckResultSchema, { description: 'The element with its new evidence, and the new model version' })
  @ApiResponse({ status: 400, description: 'NOT_A_RELATIONSHIP: the element is a dataset or a field' })
  @ApiResponse({ status: 403, description: 'CONNECTION_ACCESS_REQUIRED (details.sourceKeys): you may not use a connection it needs' })
  @ApiResponse({ status: 404, description: 'Model or element not found' })
  @ApiResponse({ status: 409, description: 'Stale model version, or the element is not in the document' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async recheck(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    const version = parseModelVersion(ifMatch);
    if (await this.metrics.isMetric(id, elementId)) return this.metrics.recheck(id, elementId, version, user);
    return this.service.recheck(id, elementId, version, user);
  }
}
