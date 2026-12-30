import { Body, Controller, Get, Headers, Param, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../../ai-usage/token-budget.exception';
import { Auth } from '../../auth/decorators/auth.decorator';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../../common/body-limit/large-body';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { CreateRegenerationRunDto } from '../dto/create-regeneration-run.dto';
import { parseModelVersion } from '../elements/semantic-model-elements.service';
import { assertMayNameConnection } from '../sources/source-choice';
import { SemanticModelRegenerationService } from './regeneration.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { SchemaDriftSchema, SemanticModelRunSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/** SMQ.16 (#324): regenerate part of a semantic model, and its schema drift. */
@ApiTag('MODEL_RUNS')
@Controller('semantic-models')
export class SemanticModelRegenerationController {
  constructor(private readonly service: SemanticModelRegenerationService) {}

  @Post(':id/runs')
  @RequestBudget()
  @AcceptsLargeBody()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Start a run that regenerates part of a semantic model',
    description:
      'Starts a run bound to the model. It works in the background; follow it with GET /semantic-models/runs/{runId}. ' +
      'Body `{ scope: datasets | context_change | failed_tables | new_tables, datasets?, tables?, instructions?, includeMetrics?, contextMode?, context?, saveContext? }`. ' +
      'Scope `context_change` is `datasets` for the datasets that a changed context is about (POST /semantic-models/{id}/context/impact): it proposes metrics ' +
      'again unless `includeMetrics` is false, and the change history names it. ' +
      'A table is `schema.table` (in the first source of the model), `{ sourceKey, schema, table }`, or `{ connectionId, database, schema, table }`, ' +
      'which also needs connections:read. A table of a connection or database the model does not have adds that source when the run is merged; ' +
      'the connection must have been tested successfully and be able to list its tables. ' +
      'contextMode `model` (default) runs with the model generation context; `override` runs with `context` (required, ' +
      'may be empty) for this run only, and `saveContext: true` also saves it to the model (audited semantic_model.context_updated, raises the ' +
      'model version). The run stores the context and the one-off instructions together in `instructions` (context first). ' +
      'The run regenerates only the tables in scope and merges the result into the model: accepted or edited elements ' +
      'are kept (the new version becomes a proposal), rejected elements stay rejected, elements of other datasets are ' +
      'not touched. A dataset whose source is a query is in scope like any other (all scopes but `new_tables`): its fields are described again ' +
      'from a profile of the query, read in a read-only session; the run never rewrites the query, its `source`, `source_keys` and `primary_key` stay as stored, ' +
      'and the run names it `(query).<dataset>` in its tables. Scope `new_tables` takes tables only: a table that only a query reads is not in the model. ' +
      'Audited `semantic_models:run:create` (ids and counts). ' +
      LARGE_BODY_DESCRIPTION,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'Optional model version; 409 MODEL_VERSION_STALE when it is no longer current' })
  @ApiData(SemanticModelRunSchema, { status: 201, description: 'The run, which has started, with its `progress` and its `plan` (the scope)' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: saving the context (`saveContext`) took too long; nothing was changed and no run was started' })
  @ApiResponse({ status: 400, description: 'Invalid body, UNKNOWN_DATASETS, DATASET_WITHOUT_TABLE, UNKNOWN_SOURCE or NOT_FAILED_TABLES (details.keys)' })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:generate, or connections:read when a table names a connection; or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): you may not use every connection of the model' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 404, description: 'Model not found, or a new connection that does not exist' })
  @ApiResponse({
    status: 422,
    description:
      'SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason: not_tested|no_discovery }) for a new source, or ' +
      'SELECTION_TOO_LARGE (details: { limit: tables|connections, max }), or ' +
      'CONTEXT_EXCEEDS_MODEL_WINDOW (details: { generalTokens, budgetTokens, window }): the typed text and the sections of the files that name no ' +
      'table are too large for a call of a model whose window is known. No run is created',
  })
  @ApiResponse({
    status: 409,
    description: 'MODEL_VERSION_STALE, MODEL_EMPTY, RUN_IN_PROGRESS (details.runId), NO_FAILED_TABLES, TABLES_IN_MODEL (details.keys), LLM_NOT_CONFIGURED (there is no AI provider) or SEMANTIC_MODEL_DELETING',
  })
  @ApiResponse({ status: 429, description: TOKEN_BUDGET_429 })
  async createRun(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateRegenerationRunDto,
    @CurrentUser() user: RequestUser,
    @Headers('if-match') ifMatch?: string,
  ) {
    const namesConnection = (body.tables ?? []).some((t) => typeof t !== 'string' && 'connectionId' in t);
    assertMayNameConnection(user, namesConnection);
    return this.service.createRun(id, body as any, user, parseModelVersion(ifMatch));
  }

  @Get(':id/drift')
  @RequestBudget()
  @ApiTag('SEMANTIC_MODELS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Compare a semantic model with the live catalog',
    description:
      'New tables in the model schemas, removed tables, new columns, removed columns and changed column types. ' +
      'Read-only catalog listings, no model call. A listing that fails is reported inconclusive with a reason code. ' +
      'Each source of the model is read on its own connection. With several, every entry has its `sourceKey`, and `sources` says per source ' +
      '`checked`, `partial` or `unavailable`; the datasets of an unavailable source are in `inconclusiveTables`. ' +
      'A dataset whose source is a query is compared with the result of its query: a table it reads that is gone (`removedTables`), a result column no field reads (`newColumns`), ' +
      'a field whose column left the result (`removedColumns`) and a changed type (`changedTypes`), each with `sourceKind: "query"` and an empty `table`. ' +
      'The columns come from a zero-row run in a read-only session; a query that cannot be read is in `inconclusiveTables` with `sourceKind: "query"` and a reason code ' +
      '(`query_not_read_only`, with nothing sent; `query_table_missing`, `query_column_missing`, `query_fails`, `timeout`, `permission_denied`, `connection_unavailable`, ...), never "no drift". ' +
      'A query never adds a `newTables` entry. 20 per user per minute (429).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SchemaDriftSchema, { description: 'The drift report' })
  @ApiResponse({ status: 403, description: 'CONNECTION_ACCESS_REQUIRED (details.sourceKeys): you may not use every connection of the model' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'MODEL_EMPTY or MODEL_SOURCE_MISSING' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds): 20 per user per minute' })
  async drift(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    await this.service.checkDriftRateLimit(user.id);
    return this.service.drift(id, user);
  }
}
