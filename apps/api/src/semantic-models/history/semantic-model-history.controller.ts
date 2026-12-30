import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import {
  HistoryAuthorsSchema,
  HistoryComparisonSchema,
  HistoryPageSchema,
  HistoryPinnedVersionSchema,
  HistoryTimelineSchema,
  HistoryVersionDetailSchema,
} from '../../change-history/history.responses';
import { HistoryPinsService } from '../../change-history/history-pins.service';
import { HistoryCompareQueryDto, HistoryElementsQueryDto, HistoryListQueryDto, ParseVersionPipe, PinVersionDto } from '../../change-history/history-query';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { SemanticModelHistoryService } from './semantic-model-history.service';

const TOO_MANY = { status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' };
const UNREADABLE = { status: 409, description: 'HISTORY_UNREADABLE: the version cannot be read back exactly' };
const DELETING = { status: 409, description: 'SEMANTIC_MODEL_DELETING' };
const UNREADABLE_OR_DELETING = { status: 409, description: `${UNREADABLE.description}. ${DELETING.description}` };
const TOO_SLOW = { status: 503, description: 'BULK_TIMEOUT: nothing was changed' };
const VERSION_MISSING = { status: 404, description: 'Model not found, or HISTORY_VERSION_NOT_FOUND: never recorded, or removed by retention' };
const ELEMENT_MISSING = { status: 404, description: 'Model not found, or HISTORY_ELEMENT_NOT_FOUND' };

/**
 * CH.5 (#1166): the change history of a semantic model. Answers hold descriptions, expressions and texts: nothing here logs or audits them.
 * CH.9 (#1170): the name of a version, its pin; not logged or audited either.
 * The budget is for the first read, which may have to record a large first version.
 */
@ApiTag('CHANGE_HISTORY')
@ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the first version took too long to record, and nothing was recorded' })
@Controller('semantic-models/:id')
export class SemanticModelHistoryController {
  constructor(
    private readonly service: SemanticModelHistoryService,
    private readonly pins: HistoryPinsService,
  ) {}

  @Get('history')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @RequestBudget()
  @ApiOperation({
    summary: 'List the versions of a semantic model',
    description:
      'Newest first. `q` finds versions by a part of the name of an element they changed; the first version recorded and one with `detailOmitted` list no element, so it does not find them. ' +
      '`to` is exclusive. The first read of a semantic model without history records its first version. At most 120 requests per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(HistoryPageSchema, { description: 'A page of versions' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse(TOO_MANY)
  list(@Param('id', ParseUUIDPipe) id: string, @Query() query: HistoryListQueryDto, @CurrentUser('id') userId: string) {
    return this.service.list(id, userId, query);
  }

  @Get('history/authors')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @RequestBudget()
  @ApiOperation({ summary: 'List who changed a semantic model', description: 'Everyone who made at least one version, by name.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(HistoryAuthorsSchema, { description: 'The people' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  authors(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.authors(id);
  }

  @Get('history/compare')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @RequestBudget()
  @ApiOperation({
    summary: 'Compare two versions of a semantic model',
    description: 'What differs, from the state after version `from` to the state after version `to`. `from` may be the newer one. At most 60 requests per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(HistoryComparisonSchema, { description: 'A page of the elements that differ' })
  @ApiResponse(VERSION_MISSING)
  @ApiResponse(UNREADABLE)
  @ApiResponse(TOO_MANY)
  compare(@Param('id', ParseUUIDPipe) id: string, @Query() query: HistoryCompareQueryDto, @CurrentUser('id') userId: string) {
    return this.service.compare(id, userId, query);
  }

  @Get('history/elements/:lineageId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @RequestBudget()
  @ApiOperation({
    summary: 'Get the changes of one element',
    description: 'The versions that changed it, newest first. One that was there when history starts has one entry more, the last, with `change: "unchanged"`. At most 120 requests per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'lineageId', type: String, format: 'uuid' })
  @ApiData(HistoryTimelineSchema, { description: 'A page of its changes' })
  @ApiResponse(ELEMENT_MISSING)
  @ApiResponse(UNREADABLE)
  @ApiResponse(TOO_MANY)
  element(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineageId', ParseUUIDPipe) lineageId: string,
    @Query() query: HistoryElementsQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.element(id, userId, lineageId, query);
  }

  @Get('history/:version')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @RequestBudget()
  @ApiOperation({
    summary: 'Get one version of a semantic model',
    description: 'What it changed, before and after: changed elements first, then those only affected. At most 120 requests per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'version', type: Number })
  @ApiData(HistoryVersionDetailSchema, { description: 'The version with a page of its elements' })
  @ApiResponse(VERSION_MISSING)
  @ApiResponse(UNREADABLE)
  @ApiResponse(TOO_MANY)
  getVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseVersionPipe) version: number,
    @Query() query: HistoryElementsQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.getVersion(id, userId, version, query);
  }

  @Put('history/:version/pin')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @RequestBudget()
  @ApiOperation({
    summary: 'Set the name of a version of a semantic model',
    description:
      'Pins the version: one with a name is never deleted by age. It replaces an earlier name, also that of another person. ' +
      'Stores a full copy of the version when it has none. Audited with the version, never the name.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'version', type: Number })
  @ApiData(HistoryPinnedVersionSchema, { description: 'The version and its name' })
  @ApiResponse(VERSION_MISSING)
  @ApiResponse(UNREADABLE_OR_DELETING)
  @ApiResponse({ status: 422, description: 'PIN_NAME_INVALID: a name has 1 to 120 characters, without control characters' })
  @ApiResponse(TOO_SLOW)
  pin(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseVersionPipe) version: number,
    @Body() { name }: PinVersionDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.pins.pin('model', id, version, name, userId);
  }

  @Delete('history/:version/pin')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @RequestBudget()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove the name of a version of a semantic model',
    description: 'Unpins the version, which stays until it is deleted by age. The answer is the same for a version without a name.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'version', type: Number })
  @ApiResponse({ status: 204, description: 'The version has no name' })
  @ApiResponse(VERSION_MISSING)
  @ApiResponse(DELETING)
  @ApiResponse(TOO_SLOW)
  async unpin(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseVersionPipe) version: number,
    @CurrentUser('id') userId: string,
  ): Promise<void> {
    await this.pins.unpin('model', id, version, userId);
  }

  @Get('elements/:elementId/history')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @RequestBudget()
  @ApiOperation({ summary: 'Get the changes of an element by its id', description: 'The same as by `lineageId`, for the id an element has in the elements routes.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiData(HistoryTimelineSchema, { description: 'A page of its changes' })
  @ApiResponse(ELEMENT_MISSING)
  @ApiResponse(UNREADABLE)
  @ApiResponse(TOO_MANY)
  ofElement(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Query() query: HistoryElementsQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.ofElement(id, userId, elementId, query);
  }
}
