import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { validate } from 'nestjs-zod';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { VerifiedQueriesService } from './verified-queries.service';
import {
  CreateVerifiedQueryDto,
  UpdateVerifiedQueryDto,
  ValidateVerifiedQueryDto,
  VerifiedQueryListQueryDto,
  validateVerifiedQuerySchema,
} from './dto/verified-query.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { VerifiedQueryListSchema, VerifiedQuerySchema, VerifiedQueryValidationResultSchema } from './verified-queries.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

const SOURCE_REFUSED = {
  status: 422,
  description:
    'The model has several connections and the SQL cannot run on one of them: VERIFIED_QUERY_CROSS_SOURCE (it reads tables of more than one), ' +
    'VERIFIED_QUERY_SOURCE_AMBIGUOUS (it does not tell which one it reads: send sourceKey) or VERIFIED_QUERY_SOURCE_INVALID ' +
    '(sourceKey is not in the model, or does not hold the tables); details.sourceKeys',
};
const SOURCE_RULE =
  ' It runs on the connection its tables are in; with several connections in the model, sourceKey says which when the SQL does not. It is stored only when it was needed, and used by every later check.';

/**
 * Verified question and SQL pairs of an ontology (DA2.15).
 *
 * The only place a verified query is created or changed: a signed-in user's
 * request with `ontologies:write`. Verified queries change answers for
 * everyone who uses the ontology. Listing needs `ontologies:read`.
 */
@ApiTag('VERIFIED_QUERIES')
@Controller('ontologies/:id/verified-queries')
export class VerifiedQueriesController {
  constructor(private readonly service: VerifiedQueriesService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'List verified queries' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'disabled'] })
  @ApiData(VerifiedQueryListSchema, { description: 'Verified queries, active first' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async list(@Param('id', ParseUUIDPipe) id: string, @Query() query: VerifiedQueryListQueryDto) {
    return this.service.list(id, query.status);
  }

  @Post()
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Create a verified query',
    description:
      'Saves a question and its SQL as verified for the ontology. An active verified query must pass the read-only validator and a warehouse dry run (400 otherwise). The question is embedded for retrieval. Audited as verified_query.created (ids and the source key only).' + SOURCE_RULE,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(VerifiedQuerySchema, { status: 201, description: 'Verified query created' })
  @ApiResponse({ status: 400, description: 'Invalid body, or the SQL failed the read-only validator or the dry run' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse(SOURCE_REFUSED)
  @ApiResponse({
    status: 409,
    description:
      'ONTOLOGY_DELETING: the ontology is being deleted. ONTOLOGY_NO_SEMANTIC_MODEL: the ontology has business concepts only. ANSWER_ALREADY_VERIFIED: an active verified query was already saved from the answer of sourceMessageId (details.verifiedQueryId); nothing is created. A disabled one does not count',
  })
  async create(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateVerifiedQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.create(id, dto, userId);
  }

  @Patch(':queryId')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Update a verified query',
    description:
      'Edit the question, SQL or notes, or enable/disable it. Changed SQL, or enabling, runs the validator and dry run again; so does another sourceKey (null clears it). Changed SQL drops the stored sourceKey unless the request sends one that is needed. Audited as verified_query.updated (ids, field names and the source key only).' + SOURCE_RULE,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'queryId', type: String, format: 'uuid' })
  @ApiData(VerifiedQuerySchema, { description: 'Verified query updated' })
  @ApiResponse({ status: 400, description: 'Invalid body, or the SQL failed the read-only validator or the dry run' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology or verified query not found' })
  @ApiResponse(SOURCE_REFUSED)
  @ApiResponse({
    status: 409,
    description:
      'ONTOLOGY_DELETING: the ontology is being deleted. ONTOLOGY_NO_SEMANTIC_MODEL: the ontology has business concepts only. ANSWER_ALREADY_VERIFIED: enabling it while another active verified query was saved from the same answer (details.verifiedQueryId); nothing is changed',
  })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('queryId', ParseUUIDPipe) queryId: string,
    @Body() dto: UpdateVerifiedQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.update(id, queryId, dto, userId);
  }

  @Delete(':queryId')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a verified query', description: 'Audited as verified_query.deleted.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'queryId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Verified query not found' })
  @ApiResponse({ status: 409, description: 'ONTOLOGY_DELETING: the ontology is being deleted' })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('queryId', ParseUUIDPipe) queryId: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.service.delete(id, queryId, userId);
  }

  @Post(':queryId/validate')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Validate a verified query again',
    description:
      'A failing active verified query is disabled with the error; so is one across connections, or whose stored sourceKey is no longer valid, and the answer is then 422. Nothing is stored for any other 422.' +
      SOURCE_RULE,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'queryId', type: String, format: 'uuid' })
  @ApiData(VerifiedQueryValidationResultSchema, { description: '{ validation, item }' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Verified query not found' })
  @ApiBody({ type: ValidateVerifiedQueryDto, required: false })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse(SOURCE_REFUSED)
  @ApiResponse({ status: 409, description: 'ONTOLOGY_DELETING: the ontology is being deleted. ONTOLOGY_NO_SEMANTIC_MODEL: the ontology has business concepts only' })
  async validate(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('queryId', ParseUUIDPipe) queryId: string,
    @CurrentUser('id') userId: string,
    // The body is optional, so it is parsed here
    @Body() body?: unknown,
  ) {
    const input = validate(body ?? {}, validateVerifiedQuerySchema);
    return this.service.validate(id, queryId, userId, input.sourceKey);
  }
}
