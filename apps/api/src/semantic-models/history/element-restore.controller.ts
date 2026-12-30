import { Body, Controller, Headers, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { ParseVersionPipe } from '../../change-history/history-query';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { parseModelVersion } from '../elements/semantic-model-elements.service';
import { RestoreElementDto } from './element-restore.dto';
import { ElementRestoreService } from './element-restore.service';
import { ModelElementRestoreSchema } from './restore.responses';

/** CH.6 (#1167): a person brings one element of a semantic model back from an older version. */
@ApiTag('CHANGE_HISTORY')
@Controller('semantic-models/:id')
export class ElementRestoreController {
  constructor(private readonly service: ElementRestoreService) {}

  @Post('history/:version/elements/:lineageId/restore')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @RequestBudget()
  @ApiOperation({
    summary: 'Restore one element of a semantic model',
    description:
      'Brings a dataset, field, relationship or metric back as it was after version `version`; for the model, the domains or a context part, its own properties, all domains or the whole context. ' +
      'The element is checked against the data source first, read-only, and the outcome is stored with it. The restore is one new version; the older ones stay. ' +
      'A dataset in the model gets its own properties back and keeps its fields; a removed one comes back with the fields it had. Verified queries and concepts are listed, never changed. ' +
      'With `dryRun` nothing is written: the answer has `canRestore`, `refusals`, `changes` (at most 200; `changesTotal` counts all) and `impact`. At most 30 requests per user per minute, dry runs included.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'lineageId', type: String, format: 'uuid', description: 'The element, from any history route' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'Current model version. Required to restore; optional on a dry run, which a stale one refuses too' })
  @ApiData(ModelElementRestoreSchema, { description: 'Dry run: { canRestore, refusals, fromVersion, nextVersion, changes, changesTotal, impact }. Restored: { version, element, impact }' })
  @ApiResponse({ status: 403, description: 'QUERY_DATASETS_DISABLED, or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): it changes more than texts of a dataset whose connection you may not use' })
  @ApiResponse({ status: 404, description: 'Model not found, HISTORY_VERSION_NOT_FOUND or HISTORY_ELEMENT_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'MODEL_VERSION_STALE, SEMANTIC_MODEL_DELETING, HISTORY_UNREADABLE, RESTORE_PARENT_MISSING, RESTORE_REFERENCE_MISSING, RESTORE_COLUMN_MISSING (each with details.missing), ' +
      'RESTORE_NAME_TAKEN, RESTORE_ELEMENT_ABSENT or RESTORE_NOTHING_TO_CHANGE. Nothing is written',
  })
  @ApiResponse({
    status: 422,
    description:
      'RESTORE_SOURCE_MISSING, RESTORE_INVALID (details.problems), or for a dataset from a query QUERY_NOT_READ_ONLY, QUERY_TABLE_NOT_FOUND, QUERY_TOO_LONG, QUERY_FAILS, PRIMARY_KEY_REQUIRED',
  })
  @ApiResponse({ status: 428, description: 'If-Match is required to restore' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds), or RATE_LIMITED for a changed query over the 20 query tests per minute' })
  @ApiResponse({ status: 503, description: 'CONNECTION_UNAVAILABLE or BULK_TIMEOUT. Nothing is written' })
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseVersionPipe) version: number,
    @Param('lineageId', ParseUUIDPipe) lineageId: string,
    @Body() body: RestoreElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.restore(id, version, lineageId, body, parseModelVersion(ifMatch), user);
  }
}
