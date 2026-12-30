import { Body, Controller, Headers, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { ParseVersionPipe } from '../../change-history/history-query';
import { WholeRestoreSchema } from '../../change-history/history.responses';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { parseModelVersion } from '../elements/semantic-model-elements.service';
import { RestoreElementDto } from './element-restore.dto';
import { ModelRestoreService } from './model-restore.service';

/** CH.7 (#1168): a person brings a whole semantic model back to an older version. */
@ApiTag('CHANGE_HISTORY')
@Controller('semantic-models/:id')
export class ModelRestoreController {
  constructor(private readonly service: ModelRestoreService) {}

  @Post('history/:version/restore')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @RequestBudget()
  @ApiOperation({
    summary: 'Restore a whole semantic model',
    description:
      'Makes the document, the business domains and the review state of every element, rejected ones included, what they were after version `version`: for example to undo an import, a bulk review or a regeneration. ' +
      'The generation context, name, description and sources of the model stay. The restore is one new version; the older ones stay. ' +
      'Nothing runs on the data source: check results come back with what they were about. Verified queries and concepts are listed, never changed, and never stop a restore. ' +
      'With `dryRun` nothing is written: the answer has `canRestore`, `refusals`, the versions that would be undone, `counts` and `impact`. At most 10 requests per user per minute, dry runs included.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'Current model version. Required to restore; optional on a dry run, which a stale one refuses too' })
  @ApiData(WholeRestoreSchema, { description: 'The preview of a dry run, or the new version' })
  @ApiResponse({ status: 403, description: 'QUERY_DATASETS_DISABLED, or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): it changes more than texts of a dataset whose connection you may not use' })
  @ApiResponse({ status: 404, description: 'Model not found or HISTORY_VERSION_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description: 'MODEL_VERSION_STALE, SEMANTIC_MODEL_DELETING, RUN_IN_PROGRESS (details.runId), HISTORY_UNREADABLE or RESTORE_NOTHING_TO_CHANGE. Nothing is written',
  })
  @ApiResponse({
    status: 422,
    description: 'RESTORE_SOURCE_MISSING, RESTORE_INVALID (details.problems), or for a dataset from a query QUERY_NOT_READ_ONLY, QUERY_TABLE_NOT_FOUND, QUERY_TOO_LONG, PRIMARY_KEY_REQUIRED',
  })
  @ApiResponse({ status: 428, description: 'If-Match is required to restore' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT. Nothing is written' })
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseVersionPipe) version: number,
    @Body() body: RestoreElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.restore(id, version, body, parseModelVersion(ifMatch), user);
  }
}
