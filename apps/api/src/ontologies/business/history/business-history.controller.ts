import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator';
import {
  HistoryAuthorsSchema,
  HistoryComparisonSchema,
  HistoryPageSchema,
  HistoryTimelineSchema,
  HistoryVersionDetailSchema,
} from '../../../change-history/history.responses';
import { HistoryCompareQueryDto, HistoryElementsQueryDto, HistoryListQueryDto, ParseVersionPipe } from '../../../change-history/history-query';
import { PERMISSIONS } from '../../../common/constants/roles.constants';
import { RequestBudget } from '../../../common/decorators/request-budget.decorator';
import { ParseUUIDPipe } from '../../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../../openapi/api-tags';
import { ApiData } from '../../../openapi/response-schema';
import { BusinessHistoryService } from './business-history.service';

const TOO_MANY = { status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' };
const UNREADABLE = { status: 409, description: 'HISTORY_UNREADABLE: the version cannot be read back exactly' };
const VERSION_MISSING = { status: 404, description: 'Ontology not found, or HISTORY_VERSION_NOT_FOUND: never recorded, or removed by retention' };
const ELEMENT_MISSING = { status: 404, description: 'Ontology not found, or HISTORY_ELEMENT_NOT_FOUND' };

/**
 * CH.5 (#1166): the change history of a business layer. Answers hold descriptions, expressions and texts: nothing here logs or audits them.
 * The budget is for the first read, which may have to record a large first version.
 */
@ApiTag('BUSINESS_HISTORY')
@ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the first version took too long to record, and nothing was recorded' })
@Controller('ontologies/:id/business')
export class BusinessHistoryController {
  constructor(private readonly service: BusinessHistoryService) {}

  @Get('history')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @RequestBudget()
  @ApiOperation({
    summary: 'List the versions of a business layer',
    description:
      'Newest first. `q` finds versions by a part of the name of an element they changed; the first version recorded and one with `detailOmitted` list no element, so it does not find them. ' +
      '`to` is exclusive. The first read of a business layer without history records its first version. At most 120 requests per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(HistoryPageSchema, { description: 'A page of versions' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse(TOO_MANY)
  list(@Param('id', ParseUUIDPipe) id: string, @Query() query: HistoryListQueryDto, @CurrentUser('id') userId: string) {
    return this.service.list(id, userId, query);
  }

  @Get('history/authors')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @RequestBudget()
  @ApiOperation({ summary: 'List who changed a business layer', description: 'Everyone who made at least one version, by name.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(HistoryAuthorsSchema, { description: 'The people' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  authors(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.authors(id);
  }

  @Get('history/compare')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @RequestBudget()
  @ApiOperation({
    summary: 'Compare two versions of a business layer',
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
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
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
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @RequestBudget()
  @ApiOperation({
    summary: 'Get one version of a business layer',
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

  @Get('concepts/:name/history')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @RequestBudget()
  @ApiOperation({ summary: 'Get the changes of a concept by its name', description: 'The same as by `lineageId`, for the concept with this name or, when there is none, the last one that had it. Its relationships and its mapping are elements of their own.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiData(HistoryTimelineSchema, { description: 'A page of its changes' })
  @ApiResponse(ELEMENT_MISSING)
  @ApiResponse(UNREADABLE)
  @ApiResponse(TOO_MANY)
  ofConcept(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @Query() query: HistoryElementsQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.ofConcept(id, userId, name, query);
  }
}
