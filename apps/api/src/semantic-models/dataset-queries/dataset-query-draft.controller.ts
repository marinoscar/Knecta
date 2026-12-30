import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../../ai-usage/token-budget.exception';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { DatasetQueryDraftDto } from '../dto/dataset-query-draft.dto';
import { assertMayNameConnection, namesConnection } from '../sources/source-choice';
import { DRAFT_CATALOG_TOKEN_BUDGET, MAX_DRAFT_TABLES } from './dataset-query-draft.catalog';
import { DatasetQueryDraftService } from './dataset-query-draft.service';
import { MAX_QUERY_DRAFT_HISTORY, MAX_QUERY_DRAFT_REQUEST_LENGTH, QUERY_DRAFT_RATE_LIMIT } from './dataset-query-draft.types';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { DatasetQueryDraftSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/** QDS.5 (#671): the AI drafts the query of a query dataset. */
@ApiTag('DATASET_QUERIES')
@Controller('semantic-models/:id')
export class DatasetQueryDraftController {
  constructor(private readonly service: DatasetQueryDraftService) {}

  @Post('dataset-queries/draft')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Draft a dataset query from a request in plain language',
    description:
      `Body { request (at most ${MAX_QUERY_DRAFT_REQUEST_LENGTH} characters), currentSql? (the query in the editor, to refine it), ` +
      `sourceKeys? (one source of the model; required when the model has several, unless datasetSource says it), datasetSource?, history?: [{ role: user|assistant, text }] (at most ` +
      `${MAX_QUERY_DRAFT_HISTORY} turns, sent by the client, not stored) }. ` +
      '`datasetSource` instead of `sourceKeys` names the one source of the query: `{ sourceKey }`, or `{ connectionId, database }`, which also needs `connections:read` and may be a connection the model does not have yet; no source is stored. ' +
      'Where the model reads every database of that connection, the query names the database asked for in front of every table (`database.schema.table`): a draft that does not is refused. The model sees the request, the current query and the history as ' +
      'typed, the saved generation context, and the catalog of the source as names only: tables, columns, data types, declared keys, foreign ' +
      `keys and comments, chosen in code (the tables the current query reads, tables that match words of the request, tables one foreign key ` +
      `away, then the model's own tables and others while there is room; at most ${MAX_DRAFT_TABLES} tables and about ${DRAFT_CATALOG_TOKEN_BUDGET} tokens). Never a data ` +
      'value, a sample, a row or a test result. The draft is checked in code before it is returned: one read-only SELECT over tables of the ' +
      'source that the catalog holds; column names are not checked. A refused draft is retried once with the problem named; then `sql` is null ' +
      'with `problems`. A request to ' +
      'change data gives `sql: null` and the problem `write_requested`. `changed` lists the lines that differ from `currentSql`. When the ' +
      'catalog was cut, `explanation` of a draft, or of an answer with no query, names the tables considered. The route runs no query on a warehouse and stores nothing but the LLM trace ' +
      `(phase queryDraft of agentConfigs.semanticModel; the trace holds the request, the history and the query). ${QUERY_DRAFT_RATE_LIMIT} per ` +
      'user per minute. Audited semantic_model.dataset_query_drafted with ids, source keys, outcome, problem codes and counts only.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DatasetQueryDraftSchema, { description: '{ sql: string|null, explanation, reads: [{ sourceKey, database, schema, table }], changed: [{ line }], ' +
      'problems: [{ code, line, column, table?, suggestion? }], traceId }' })
  @ApiResponse({ status: 400, description: 'Invalid body (also sourceKeys and datasetSource together), or UNKNOWN_SOURCE (details.keys): datasetSource names a key the model does not have' })
  @ApiResponse({ status: 403, description: 'QUERY_DATASETS_DISABLED or QUERY_DRAFT_DISABLED: switched off in system settings; no semantic_models:write, or no connections:read when datasetSource names a connection; or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): you may not use a connection it needs' })
  @ApiResponse({ status: 404, description: 'Model not found, or datasetSource names a connection that does not exist' })
  @ApiResponse({ status: 409, description: 'LLM_NOT_CONFIGURED, or MODEL_SOURCE_MISSING (the model has no source, and there is no datasetSource)' })
  @ApiResponse({
    status: 422,
    description:
      'SOURCE_REQUIRED (several sources and no sourceKeys), SOURCE_NOT_FOUND (no such ' +
      'source key), SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason }), QUERY_TOO_LONG (currentSql over semanticModel.queryDatasets.maxQueryLength), or CONTEXT_EXCEEDS_MODEL_WINDOW',
  })
  @ApiResponse({ status: 429, description: `RATE_LIMITED: over ${QUERY_DRAFT_RATE_LIMIT} requests per minute (details.retryAfterSeconds). ${TOKEN_BUDGET_429}` })
  @ApiResponse({ status: 502, description: 'DRAFT_FAILED (the model call failed) or DRAFT_INVALID_RESPONSE (the answer could not be read)' })
  @ApiResponse({ status: 503, description: 'CATALOG_UNAVAILABLE: the catalog of the source cannot be read (details.reason)' })
  async draft(@Param('id', ParseUUIDPipe) id: string, @Body() body: DatasetQueryDraftDto, @CurrentUser() user: RequestUser) {
    assertMayNameConnection(user, namesConnection(body));
    await this.service.checkRateLimit(user.id);
    return this.service.draft(id, body, user);
  }
}
