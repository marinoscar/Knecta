import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { DatasetQueryTestDto } from '../dto/dataset-query-test.dto';
import { DatasetQueryTestService } from './dataset-query-test.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { DatasetQueryTestSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/** QDS.3 (#669): test the query of a dataset, read-only, and return its columns and first rows. */
@ApiTag('DATASET_QUERIES')
@Controller('semantic-models/:id')
export class DatasetQueryTestController {
  constructor(private readonly service: DatasetQueryTestService) {}

  @Post('dataset-queries/test')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Test a dataset query read-only',
    description:
      'Body { sql, sourceKeys? }. Stores nothing. The read-only rules run first: a query they refuse is answered `blocked` and no connection is opened. ' +
      'Then the tables are checked against the live catalog, the columns and their data types are read by a zero-row run, the first rows (`semanticModel.queryDatasets.testRowLimit`) are read and the rows are counted, ' +
      'each statement in a read-only session under `testTimeoutSeconds`. A check that cannot run (connection down, time limit, missing permission) is `inconclusive`, never `passed`. ' +
      '`readOnlySession` is the real state of the engine layer: `in_place`, `not_offered` (the database has no read-only session) or `not_checked`. ' +
      'The rows go to the caller only: they are never stored, logged or audited, and a column whose name matches `dataAgent.valueIndex.denyPatterns` has every value replaced by "[hidden]". ' +
      'A database error is returned as a code, a position and a name, never its text. ' +
      'Requires `semantic_models:write`; 20 per user per minute; audited `semantic_model.dataset_query_tested` (ids, status, counts and duration).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DatasetQueryTestSchema, { description: '{ status: passed|failed|blocked|inconclusive, checks: [{ name: read_only|tables_exist|runs|column_names, outcome: passed|failed|not_run|inconclusive, code? }], ' +
      'problems: [{ code, line?, column?, table?, columnName?, suggestion?, engineCode? }], columns: [{ name, dataType, fromTable?, hidden? }], ' +
      'reads: [{ sourceKey, database, schema, table }], rows, rowCount, rowCountReason: timeout|unavailable|null, truncated, durationMs, ' +
      'readOnlyLogin: true|false|"unknown", readOnlySession: in_place|not_offered|not_checked }. ' +
      'With two or more `sourceKeys` (#676) the query is DuckDB SQL that writes each table `<source>.<schema>.<table>` (the source key with `-` as `_`; ' +
      '`<source>.<database>.<schema>.<table>` where the source covers several databases). Each table is read on its own connection by one read-only statement ' +
      'built in code, at most `dataAgent.research.intermediateRowCap` rows, and the query runs in DuckDB; the answer adds ' +
      '`inputs: [{ sourceKey, table, rows, durationMs }]` and `joinMs`. A table over the row cap: nothing runs, the `runs` check is `inconclusive` with code `input_too_large` ' +
      'and the problem names the table. `readOnlySession` is `in_place` only when every connection read in a read-only session.' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 403, description: 'QUERY_DATASETS_DISABLED, or no `semantic_models:write`' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 422, description: 'QUERY_TOO_LONG, SOURCE_REQUIRED, SOURCE_NOT_FOUND or SOURCE_NOT_DISCOVERABLE' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED (details.retryAfterSeconds)' })
  async test(@Param('id', ParseUUIDPipe) id: string, @Body() body: DatasetQueryTestDto, @CurrentUser('id') userId: string) {
    this.service.checkRateLimit(userId);
    return this.service.test(id, body, userId);
  }
}
