import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../../common/body-limit/large-body';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ContextImpactDto, UpdateGenerationContextDto } from '../dto/generation-context.dto';
import { parseModelVersion } from '../elements/semantic-model-elements.service';
import { CONTEXT_IMPACT_RATE_LIMIT, ContextImpactService } from './context-impact.service';
import { GenerationContextService } from './generation-context.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { ContextImpactSchema, ContextSectionSchema, GenerationContextSchema, GenerationContextUpdatedSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

const VIEW_DESCRIPTION =
  '{ semanticModelId, context (the joined text of the parts, or null), parts: [{ id, kind: text|file|sql, title, text, addedBy: { id, name } | null, addedAt, fileName, mime, bytes, pages, pagesWithoutText, chars, words, readStatus, readCode, sections: { total, general, targeted } }], length, createdBy: { id, name } | null, updatedBy: { id, name } | null, updatedAt, modelVersion }';

/** SMS.1 (#460): the generation context every AI run on a semantic model reads. */
@ApiTag('MODEL_CONTEXT')
@Controller('semantic-models/:id/context')
export class GenerationContextController {
  constructor(
    private readonly service: GenerationContextService,
    private readonly impactService: ContextImpactService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the generation context',
    description:
      'What every AI step on the model reads, first in its prompt, whole or (of a large one) the parts each call needs: an ordered list of parts, each a text or the text of a file. ' +
      '`context` is the text the AI gets: the parts separated by a blank line, a file preceded by a line with its name. Null when the model has none. ' +
      'A file that could not be read is in `parts` with its `readCode` and an empty text, and not in `context`. A file that is still read or not saved is not here. ' +
      '`sections` counts the pieces of a text, and those that name a table of the model.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(GenerationContextSchema, { description: VIEW_DESCRIPTION })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  @Get('sections/:sectionId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get one section of the generation context',
    description:
      'The text of the section that the `provenance` of an element names (`sectionId`), with its heading and, of a PDF, its pages. ' +
      'Only of the saved context of this model: a file that is not saved is not found.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'sectionId', type: String, format: 'uuid' })
  @ApiData(ContextSectionSchema, { description: 'The section' })
  @ApiResponse({ status: 404, description: 'Model not found, or CONTEXT_SECTION_NOT_FOUND: the text was changed or removed since' })
  async section(@Param('id', ParseUUIDPipe) id: string, @Param('sectionId', ParseUUIDPipe) sectionId: string) {
    return this.service.section(id, sectionId);
  }

  @Put()
  @RequestBudget()
  @AcceptsLargeBody()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Replace the generation context',
    description:
      'Body { parts: [{ id?, kind: text|file|sql, title, text }] } (the whole list, in order), or { context } (one text). An empty list or text ' +
      'clears the context. A part with the id of a stored part keeps who added it and when; without a `text` it stays exactly as it is stored, ' +
      'its other fields ignored. The id of a file you uploaded with `staged=true` saves that file. A text is stored as it is sent; a part with ' +
      `only white space is left out. ${LARGE_BODY_DESCRIPTION} ` +
      'A change raises the model version; saving the same context changes nothing. ' +
      'Audited semantic_model.context_updated with ids and lengths only, never the text.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The model version (`modelVersion`) the change is based on. 409 MODEL_VERSION_STALE when it is no longer current, 428 when absent.',
  })
  @ApiData(GenerationContextUpdatedSchema, { description: `${VIEW_DESCRIPTION} plus changed (false when the context was already stored)` })
  @ApiResponse({ status: 400, description: 'Invalid body (neither or both of parts and context, or a text that cannot be stored), or an If-Match that is not a version' })
  @ApiResponse({ status: 404, description: 'Model not found, or CONTEXT_FILE_NOT_FOUND: an entry without a text names no part of the model and no file you uploaded' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE; CONTEXT_FILE_READING: a file of the list is still being read; CONTEXT_FILE_LIMIT: over 50 files; SEMANTIC_MODEL_DELETING' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async put(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateGenerationContextDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.put(id, body, parseModelVersion(ifMatch), userId);
  }

  @Post('impact')
  @RequestBudget()
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Preview what a changed context touches',
    description:
      'Body { parts } as `PUT` takes it. Compares the texts with the context as it is and names the datasets that the changed sections are about, ' +
      'and the metrics whose formula uses one. `everything` when a note or a section about no table in particular changed: the lists then hold ' +
      'every dataset and metric. White space, a page break or the same file again touches nothing, nor does a section about tables that the model ' +
      'does not have. Writes nothing, calls no model, reads names of tables only and is not audited. ' +
      `To save the context, use \`PUT\`; to update what it touches, start a run with the scope \`context_change\`. ${LARGE_BODY_DESCRIPTION}`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ContextImpactSchema, { description: '{ changes: [{ kind, partId, title, everything, datasets, metrics }], everything, datasets, metrics, unchanged }' })
  @ApiResponse({ status: 400, description: 'Invalid body, or a text that cannot be stored' })
  @ApiResponse({ status: 404, description: 'Model not found, or CONTEXT_FILE_NOT_FOUND: an entry without a text names no part of the model and no file you uploaded' })
  @ApiResponse({ status: 409, description: 'CONTEXT_FILE_READING: a file of the list is still being read; CONTEXT_FILE_LIMIT: over 50 files; SEMANTIC_MODEL_DELETING' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 429, description: `TOO_MANY_REQUESTS: over ${CONTEXT_IMPACT_RATE_LIMIT} per user per minute (details.retryAfterSeconds)` })
  async impact(@Param('id', ParseUUIDPipe) id: string, @Body() { parts }: ContextImpactDto, @CurrentUser() user: RequestUser) {
    return this.impactService.impact(id, parts, user);
  }
}
