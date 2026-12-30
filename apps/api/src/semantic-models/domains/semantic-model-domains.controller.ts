import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../../ai-usage/token-budget.exception';
import { validate } from 'nestjs-zod';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { PutDomainsDto, SuggestDomainsDto, suggestDomainsSchema } from '../dto/domains.dto';
import { parseModelVersion } from '../elements/semantic-model-elements.service';
import { SemanticModelDomainsService } from './semantic-model-domains.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { DomainSuggestionsSchema, ModelDomainsSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/**
 * SMQ.19 (#482): the business domains of a semantic model. A domain groups
 * datasets on screen; it is Knecta extension data of the Ossie document.
 */
@ApiTag('MODEL_DOMAINS')
@Controller('semantic-models/:id/domains')
export class SemanticModelDomainsController {
  constructor(private readonly service: SemanticModelDomainsService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the business domains and the domain of each dataset',
    description:
      '`{ modelVersion, domains: [{ name, description, origin: schema|ai|user, status: suggested|accepted|edited, datasetCount }], ' +
      'unassignedCount, datasets: [{ name, label, schema, description, domain, reason }] }`. `description` of a dataset is its ' +
      'first sentence. Requires `semantic_models:read`.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ModelDomainsSchema, { description: 'The domains and the model version' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  @Put()
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Replace the business domains and dataset assignments',
    description:
      'The body is the whole wanted state: `{ domains: [{ name, description?, status?, previousName? }], assignments: [{ dataset, domain | null }] }`. ' +
      '`previousName` renames a domain (its datasets follow). A domain of the model that is not listed is removed and its datasets ' +
      'become unassigned unless reassigned in the same body (a merge). A dataset not listed keeps its domain. A new domain gets ' +
      'origin `user` and status `edited`; a changed one becomes `edited`; `status: "accepted"` accepts an unchanged suggested domain. ' +
      'Names are unique without regard to letter case, at most 60 characters; descriptions at most 300. A domain change never marks ' +
      'an element edited or an ontology out of date. Requires `semantic_models:write`; audited `semantic_model.domains_changed` (counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The model version (`modelVersion`) the change is based on. 409 MODEL_VERSION_STALE when it is no longer current, 428 when absent.',
  })
  @ApiData(ModelDomainsSchema, { description: 'The domains after the change, with the new model version' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE or MODEL_EMPTY' })
  @ApiResponse({ status: 422, description: 'DOMAINS_INVALID with `problems` ([{ pointer, message }]), or OSSIE_SCHEMA_INVALID' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async replace(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PutDomainsDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.replace(id, body as any, parseModelVersion(ifMatch), user);
  }

  @Post('suggest')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Suggest business domains without saving them',
    description:
      'Runs the domain suggestion of a generation run on the stored model: database schemas first, then one model call (phase `domains`), which reads the generation context of the model. ' +
      'Returns the suggestion in the shape of `GET /domains`, with a reason and `currentDomain` per dataset, `assignments`, the `report` ' +
      '(answer, counts, `fallback` when the call failed and the schema domains were used) and token `usage`. Nothing is saved: apply what you keep with ' +
      '`PUT /domains`. Spends tokens: 10 per user per minute (429). `report.answer` is `skipped` when `semanticModel.domains.enabled` is off ' +
      'or the model has fewer than two datasets. Requires `semantic_models:generate`; audited `semantic_model.domains_suggested` (counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DomainSuggestionsSchema, { description: 'The suggestion' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'LLM_NOT_CONFIGURED or MODEL_EMPTY' })
  @ApiResponse({ status: 422, description: 'CONTEXT_EXCEEDS_MODEL_WINDOW: what a call reads of the context does not fit the configured model (details.contextTokens, promptTokens, modelWindowTokens, phase, model), or the typed text and the sections of the files that name no table are too large for every call (details.generalTokens, budgetTokens, window)' })
  @ApiResponse({ status: 429, description: `Too many suggestions (details.retryAfterSeconds). ${TOKEN_BUDGET_429}` })
  @ApiBody({ type: SuggestDomainsDto, required: false })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  async suggest(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    // The body is optional (no body uses the default provider), so it is parsed here
    @Body() body?: unknown,
  ) {
    const input = validate(body ?? {}, suggestDomainsSchema);
    await this.service.checkSuggestRateLimit(user.id);
    return this.service.suggest(id, input, user);
  }
}
