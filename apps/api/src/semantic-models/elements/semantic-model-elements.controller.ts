import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import {
  BulkElementsDto,
  CHECK_STATUS_VALUES,
  ELEMENT_KIND_VALUES,
  ELEMENT_ORIGIN_VALUES,
  ELEMENT_SORT_VALUES,
  ELEMENT_SOURCE_VALUES,
  ElementQueryDto,
  REVIEW_STATUS_VALUES,
  ResolveProposalDto,
  ReviewElementDto,
} from '../dto/elements.dto';
import { SemanticModelElementsService, parseModelVersion } from './semantic-model-elements.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { ElementDetailSchema, ElementPageSchema, ElementReviewResultSchema, ElementsBulkResultSchema, ElementsSummarySchema, ProposalResultSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

const IF_MATCH = {
  name: 'If-Match',
  required: true,
  description: 'The model version (`modelVersion`) the change is based on. 409 MODEL_VERSION_STALE when it is no longer current, 428 when absent.',
};

/**
 * SMQ.5: review state of the elements (datasets, fields, relationships,
 * metrics) of a semantic model.
 */
@ApiTag('MODEL_ELEMENTS')
@Controller('semantic-models/:id/elements')
export class SemanticModelElementsController {
  constructor(private readonly service: SemanticModelElementsService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the elements of a semantic model with their review state',
    description: 'Paged (50, at most 100). Each row has the element summary a list needs (name, expression or columns, first line of the description), review and check status, origin and evidence (counts and ratios only), and `review`: how much it needs a review, why, and how often SQL that people wrote shows it. Requires `semantic_models:read`.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'kind', required: false, enum: ELEMENT_KIND_VALUES })
  @ApiQuery({ name: 'status', required: false, enum: REVIEW_STATUS_VALUES })
  @ApiQuery({ name: 'check', required: false, enum: CHECK_STATUS_VALUES })
  @ApiQuery({ name: 'origin', required: false, enum: ELEMENT_ORIGIN_VALUES, description: 'One or several, separated by commas' })
  @ApiQuery({ name: 'source', required: false, enum: ELEMENT_SOURCE_VALUES, description: '`names_only`: elements with no provenance, or only of the kinds `catalog` and `profile`; never one a person added, nor a relationship the database declares' })
  @ApiQuery({ name: 'sort', required: false, enum: ELEMENT_SORT_VALUES, description: '`review`: elements that need a review first, then the riskiest, then the most used, then by key. `name`, the default: by kind, then key' })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Text in the element key' })
  @ApiQuery({ name: 'dataset', required: false, type: String, description: 'Elements of one dataset (its fields, metrics and relationships)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiData(ElementPageSchema, { description: 'Paged elements and the model version' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async list(@Param('id', ParseUUIDPipe) id: string, @Query() query: ElementQueryDto) {
    return this.service.list(id, query as any);
  }

  @Get('summary')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Count the elements per kind, review status and check status', description: 'Requires `semantic_models:read`.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ElementsSummarySchema, { description: 'Counts' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async summary(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.summary(id);
  }

  @Post('bulk')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Accept, reject, delete or add synonyms to elements in bulk',
    description:
      '`accept` with a filter and no ids takes elements still to review (`filter.reviewStatus`, default `needs_review`), never a rejected one, and by default only those whose checks passed (datasets and fields, which have no check: not failed); `includeFailedChecks: true` also takes failed and inconclusive ones, but never a metric that does not run on the data source (`dry_run_failed`): it is counted in `excluded.failedChecks`, and accepting one by id is 409 METRIC_DOES_NOT_RUN with `details.keys`, also on `dryRun`. The same holds for a relationship whose check `failed`, with 409 RELATIONSHIP_NOT_PROVEN. `filter.kind` is one kind or several; `filter.dataset` is a dataset with its fields (and metrics and relationships unless `kind` narrows it). `dryRun: true` (accept or reject) returns `counts` per kind and `excluded` without writing; If-Match is then optional, but a stale one is 409. The applied response carries the same `counts`. `reject` removes elements from the document and keeps them as proposals. `delete_rejected` deletes rejected proposals and never touches the document. All or nothing: 409 ELEMENT_REFERENCED lists the keys that use an element. `add_synonyms` (SMS.4) takes `items: [{ elementId, synonyms[] }]` (1-200 field elements, 1-10 synonyms each) and nothing else: it appends the synonyms to each field in one write, dropping any equal (case, spaces, underscores and hyphens ignored) to an existing synonym, the raw field name or an earlier one, and keeping at most 10 per field; changed fields are marked edited and keep their review status; the response adds `synonyms: { requested, added, duplicates, overCap }` and `fields: [{ elementId, key, added, synonyms }]`. 404 ELEMENT_NOT_FOUND, 400 NOT_A_FIELD, 409 ELEMENT_NOT_IN_MODEL (rejected or not in the document). Requires `semantic_models:write`; audited `semantic_model.element_reviewed` (ids, keys and counts; never a synonym).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader(IF_MATCH)
  @ApiData(ElementsBulkResultSchema, { description: 'Changed count, keys, counts per kind, excluded counts and the new model version; with dryRun, the counts only; add_synonyms: changed, keys, counts, synonyms and fields' })
  @ApiResponse({ status: 400, description: 'Invalid body, or NOT_A_FIELD for add_synonyms' })
  @ApiResponse({ status: 404, description: 'Model not found, or ELEMENT_NOT_FOUND for add_synonyms' })
  @ApiResponse({ status: 409, description: 'Stale model version, a reference or parent conflict, METRIC_DOES_NOT_RUN or RELATIONSHIP_NOT_PROVEN' })
  @ApiResponse({ status: 422, description: 'The document would not be valid' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async bulk(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: BulkElementsDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.bulk(id, body as any, parseModelVersion(ifMatch), user);
  }

  @Patch(':elementId')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Accept or reject one element',
    description:
      'Rejecting an element in the model removes it from the document and keeps its fragment; accepting a rejected proposal puts it back. 409 ELEMENT_REFERENCED with the referencing keys when a rejection would leave a dangling reference. 409 METRIC_DOES_NOT_RUN with `details.keys` when a metric whose formula does not run on the data source (`dry_run_failed`) would be accepted, or put back into the model. 409 RELATIONSHIP_NOT_PROVEN with `details.keys` when a relationship whose check `failed` would be accepted; an `inconclusive` one can be. Requires `semantic_models:write`; audited `semantic_model.element_reviewed`.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiHeader(IF_MATCH)
  @ApiData(ElementReviewResultSchema, { description: 'The element and the new model version' })
  @ApiResponse({ status: 404, description: 'Model or element not found' })
  @ApiResponse({ status: 409, description: 'Stale model version, a reference or parent conflict, METRIC_DOES_NOT_RUN or RELATIONSHIP_NOT_PROVEN' })
  @ApiResponse({ status: 422, description: 'The document would not be valid' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async review(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Body() body: ReviewElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.review(id, elementId, body.reviewStatus, parseModelVersion(ifMatch), userId);
  }
  @Get(':elementId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get one element with its Ossie fragment',
    description:
      '`fragment` is the element as it is in the model (or the fragment of a rejected proposal); `regeneratedProposal` ' +
      '(`{ runId, fragment }` or null) is the version a regeneration produced for an accepted or edited element (SMQ.16). ' +
      'Requires `semantic_models:read`.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiData(ElementDetailSchema, { description: 'The element' })
  @ApiResponse({ status: 404, description: 'Model or element not found' })
  async get(@Param('id', ParseUUIDPipe) id: string, @Param('elementId', ParseUUIDPipe) elementId: string) {
    return this.service.get(id, elementId);
  }

  @Post(':elementId/proposal')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Apply or dismiss the regenerated version of an element',
    description:
      '`{ action: apply | dismiss }`. Apply puts the version a regeneration produced in place of the element (a dataset keeps ' +
      'its fields and metrics) and marks it accepted by you; dismiss keeps the element as it is. 409 NO_PROPOSAL when the ' +
      'element holds none. Applying a relationship with the same join as one whose check failed is 409 RELATIONSHIP_NOT_PROVEN ' +
      '(`details.keys`); with another join its check goes back to `not_checked`. Requires `semantic_models:write`; audited `semantic_model.element_reviewed`.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiHeader(IF_MATCH)
  @ApiData(ProposalResultSchema, { description: '{ action, modelVersion, element }' })
  @ApiResponse({ status: 403, description: 'CONNECTION_ACCESS_REQUIRED (details.sourceKeys): it changes more than texts of a dataset whose connection you may not use' })
  @ApiResponse({ status: 404, description: 'Model or element not found' })
  @ApiResponse({ status: 409, description: 'Stale model version, NO_PROPOSAL or ELEMENT_CONFLICT' })
  @ApiResponse({ status: 422, description: 'The document would not be valid' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async resolveProposal(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Body() body: ResolveProposalDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.resolveProposal(id, elementId, body.action, parseModelVersion(ifMatch), user);
  }
}
