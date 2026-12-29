import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Put } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { AnswerReviewService } from './answer-review.service';
import { PutAnswerReviewDto } from './answer-review.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { AnswerReviewSchema } from './feedback.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/**
 * The review of one answer in the ontology's review queue (DIAG2.3, #545):
 * the cause of the failure and what the right answer was. One per answer,
 * shared by every reviewer. Nothing here creates a verified query.
 */
@ApiTag('ANSWER_FEEDBACK')
@Controller('ontologies/:id/answer-reviews/:messageId')
export class AnswerReviewController {
  constructor(private readonly service: AnswerReviewService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({ summary: 'Get the review of an answer' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiData(AnswerReviewSchema, { description: 'The review' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'No review of this message on this ontology' })
  async get(@Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string) {
    return this.service.get(id, messageId);
  }

  @Put()
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Record the review of an answer',
    description:
      'Creates or replaces the one review of an answer; an absent optional field is cleared, and the last write wins. Only an answer of the review queue (it has feedback) or one already reviewed can be reviewed. ' +
      'Expected datasets must be in the semantic model and expected concepts in the business ontology (at most 20 each). Corrected SQL is checked read-only and dry-run on the warehouse; it is never executed and no row is stored. `correctedSqlCheckedAt` is null when the engine cannot dry-run the statement. Names and SQL that did not change are not checked again. ' +
      '`keepTraces: true` exempts the traces of the answer, which can hold data values, from retention until it is set to false or the review is removed. ' +
      'Never creates or changes a verified query. Audited as data_agent.answer_reviewed, data_agent.traces_kept and data_agent.traces_keep_removed (ids, codes and counts).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiData(AnswerReviewSchema, { description: 'The saved review' })
  @ApiResponse({ status: 400, description: 'Invalid body, or the message is not an answer' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or no such answer in its review queue' })
  @ApiResponse({ status: 409, description: 'BENCHMARK_CHAT_NO_REVIEW, MESSAGE_NOT_FINISHED, or ONTOLOGY_NO_SEMANTIC_MODEL: the ontology has business concepts only' })
  @ApiResponse({
    status: 422,
    description:
      'REVIEW_INVALID with details.problems [{ field, code, value?, message? }]: UNKNOWN_DATASET, UNKNOWN_CONCEPT, SQL_NOT_READ_ONLY, SQL_CHECK_FAILED',
  })
  async put(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() dto: PutAnswerReviewDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.put(id, messageId, userId, dto);
  }

  @Delete()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove the review of an answer',
    description:
      'The traces of the answer follow retention again. Audited as data_agent.answer_review_removed, and data_agent.traces_keep_removed when they were kept.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Removed' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'No review of this message on this ontology' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.service.remove(id, messageId, userId);
  }
}
