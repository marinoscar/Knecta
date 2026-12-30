import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../../common/body-limit/large-body';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { DraftContextService } from '../context/draft-context.service';
import { CreateModelDraftDto, DraftDocumentTablesQueryDto, UpdateDraftContextDto, UpdateModelDraftDto } from '../dto/model-draft.dto';
import { DraftContextSchema, DraftDocumentTablesSchema, ModelDraftListSchema, ModelDraftSchema } from '../semantic-models.responses';
import { DraftDocumentTablesService } from './draft-document-tables.service';
import { ModelDraftsService } from './model-drafts.service';

const NOT_FOUND = 'DRAFT_NOT_FOUND, also for a draft of another person';
const SELECTION_422 = 'SELECTION_TOO_LARGE (details: { limit: tables|connections, max })';
const SELECTION_400 = 'Invalid body, or CONNECTION_NOT_CHOSEN: a table of a connection that is not in connectionIds (details.connectionIds)';

/** SCE.6 (#1340): the drafts of the wizard for a new semantic model. Only their owner sees them. */
@ApiTag('MODEL_DRAFTS')
@Controller('semantic-models/drafts')
export class ModelDraftsController {
  constructor(
    private readonly drafts: ModelDraftsService,
    private readonly context: DraftContextService,
    private readonly documentTables: DraftDocumentTablesService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE], access: 'in-service' })
  @ApiOperation({
    summary: 'List your drafts',
    description: 'Your own drafts of new semantic models, the last changed first, with counts in place of the tables and the context.',
  })
  @ApiData(ModelDraftListSchema, { description: 'Your drafts, and the most a person can have' })
  async list(@CurrentUser() user: RequestUser) {
    return this.drafts.list(user);
  }

  @Post()
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE], access: 'in-service' })
  @ApiOperation({
    summary: 'Create a draft',
    description:
      'A draft of a new semantic model, kept until a run starts from it, it is deleted, or 7 days after its last change. Every field is optional. ' +
      'The tables are checked against their connections only when a run starts. `fromRunId` copies the name, the description, the tables and the ' +
      'context of a failed or cancelled run that was to make a new model (it needs semantic_models:read); another field of the body wins over the copied one.',
  })
  @ApiData(ModelDraftSchema, { status: 201, description: 'The draft' })
  @ApiResponse({ status: 400, description: SELECTION_400 })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:generate, or semantic_models:read with fromRunId' })
  @ApiResponse({ status: 404, description: 'The run of fromRunId does not exist, or you have no access to it: a run without a semantic model is seen by whoever started it' })
  @ApiResponse({
    status: 409,
    description: 'DRAFT_LIMIT: you have 10 drafts (details: { maxDrafts, oldest: { id, name, updatedAt } }); RUN_NOT_RETRYABLE: the run did not fail and was not cancelled, or it is of an existing model',
  })
  @ApiResponse({ status: 422, description: SELECTION_422 })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async create(@Body() body: CreateModelDraftDto, @CurrentUser() user: RequestUser) {
    if (body.fromRunId && !user.permissions.includes(PERMISSIONS.SEMANTIC_MODELS_READ)) throw new ForbiddenException('Reading a run requires semantic_models:read');
    return this.drafts.create(body, user);
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE], access: 'in-service' })
  @ApiOperation({ summary: 'Get a draft' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ModelDraftSchema, { description: 'The draft; its context has a route of its own' })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.drafts.get(id, user);
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE], access: 'in-service' })
  @ApiOperation({
    summary: 'Update a draft',
    description: 'Changes the fields that are sent; the last write wins. `selection` and `connectionIds` are whole lists. Moves the day on which the draft is deleted.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ModelDraftSchema, { description: 'The draft after the change' })
  @ApiResponse({ status: 400, description: SELECTION_400 })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({ status: 422, description: SELECTION_422 })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateModelDraftDto, @CurrentUser() user: RequestUser) {
    return this.drafts.update(id, body, user);
  }

  @Delete(':id')
  @RequestBudget()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE] })
  @ApiOperation({ summary: 'Delete a draft', description: 'With its context; a file that is being read is read no further.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string): Promise<void> {
    await this.drafts.remove(id, userId);
  }

  @Get(':id/context')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE] })
  @ApiOperation({
    summary: 'Get the context of a draft',
    description:
      'As the generation context of a model, without a version. A file that waits or is read is listed with `readStatus` null and its `progress`. ' +
      'A file that could not be read is in `parts` with its `readCode` and not in `context`.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DraftContextSchema, { description: 'The context, with what a person can add to it in `limits`' })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  async getContext(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string) {
    return this.context.get(id, userId);
  }

  @Get(':id/tables-in-documents')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE, PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'List the tables that the context of a draft names',
    description:
      'Looks up the names in the notes and files of the draft on its connections, by the exact name without letter case, and returns those that are tables. ' +
      'A table counts for a section that holds its name as a whole word; a name that is short or a common word counts only with its schema before it. ' +
      'A connection that you do not reach any more is left out. Each connection is searched as in `GET /catalog/tables` without a database. A file that is still being read adds nothing yet. Calls no model and stores nothing; 30 per user per minute; not audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: 'Default 25, at most 100' })
  @ApiData(DraftDocumentTablesSchema, { description: 'One page of the tables, and what could not be looked up' })
  @ApiResponse({ status: 400, description: 'Invalid query' })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({ status: 422, description: 'SOURCE_NOT_DISCOVERABLE: Knecta cannot list the tables of a connection of the draft (details.connectionId, details.reason)' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' })
  async tablesInDocuments(@Param('id', ParseUUIDPipe) id: string, @Query() query: DraftDocumentTablesQueryDto, @CurrentUser() user: RequestUser) {
    return this.documentTables.list(id, query, user);
  }

  @Put(':id/context')
  @RequestBudget()
  @AcceptsLargeBody()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE] })
  @ApiOperation({
    summary: 'Replace the context of a draft',
    description:
      'Body { parts: [{ id?, kind: text|file|sql, title, text }] }, the whole list in order; the last write wins. An entry with the `id` of a stored ' +
      'part and no `text` stays exactly as it is stored. A file that is still being read and that the list does not name stays, at the end: remove it ' +
      `with DELETE context/files/{fileId}. ${LARGE_BODY_DESCRIPTION}`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DraftContextSchema, { description: 'The context after the change' })
  @ApiResponse({ status: 400, description: 'Invalid body, or a text that cannot be stored' })
  @ApiResponse({ status: 404, description: `${NOT_FOUND}; CONTEXT_FILE_NOT_FOUND: an entry without a text names no part of the draft` })
  @ApiResponse({ status: 409, description: 'CONTEXT_FILE_LIMIT: over 50 files (details.maxFiles)' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async putContext(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateDraftContextDto, @CurrentUser('id') userId: string) {
    return this.context.put(id, body.parts, userId);
  }
}
