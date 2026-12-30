import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { AnswerFeedbackService } from './answer-feedback.service';
import {
  AnswerFeedbackQueueQueryDto,
  PutAnswerFeedbackDto,
  UpdateAnswerFeedbackReviewDto,
} from './answer-feedback.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { AnswerFeedbackPageSchema, AnswerFeedbackQueueItemSchema, AnswerFeedbackSchema } from './feedback.responses';

/**
 * Feedback on an answer (DA4.18): the chat owner's own rating of one
 * assistant message.
 */
@ApiTag('ANSWER_FEEDBACK')
@Controller('data-agent/chats/:chatId/messages/:messageId/feedback')
export class AnswerFeedbackController {
  constructor(private readonly service: AnswerFeedbackService) {}

  @Put()
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE] })
  @ApiOperation({
    summary: 'Rate an answer',
    description:
      'Creates or replaces your feedback on one finished assistant message of your own chat. `down` needs a reason; `up` takes no reason or comment; the comment is at most 1,000 characters. `reviewRequested: true` puts it in the review queue (status `open`). Benchmark trial chats answer 409 BENCHMARK_CHAT_NO_FEEDBACK. 403 FEEDBACK_DISABLED while dataAgent.feedback.enabled is off. Audited as data_agent.feedback_recorded (ids and the rating).',
  })
  @ApiParam({ name: 'chatId', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiData(AnswerFeedbackSchema, { description: 'Feedback saved' })
  @ApiResponse({ status: 400, description: 'Invalid body, or the message is not an answer' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:write, or feedback is switched off (FEEDBACK_DISABLED)' })
  @ApiResponse({ status: 404, description: 'Chat or message not found (or not your chat)' })
  @ApiResponse({ status: 409, description: 'Benchmark chat, or the answer is still being written (MESSAGE_NOT_FINISHED)' })
  async put(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() dto: PutAnswerFeedbackDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.upsert(chatId, messageId, userId, dto);
  }

  @Delete()
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove your rating of an answer', description: 'Only for an answer in your own chat. Also while dataAgent.feedback.enabled is off. Audited as data_agent.feedback_removed.' })
  @ApiParam({ name: 'chatId', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Removed' })
  @ApiResponse({ status: 404, description: 'Chat, message or feedback not found' })
  async remove(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.service.remove(chatId, messageId, userId);
  }
}

/**
 * The review queue of an ontology (DA4.18). Reviewers administer the
 * ontology (`ontologies:write`) and so see the question, the final SQL, an
 * evidence summary, the rating, reason and comment of each item. Benchmark
 * trial chats are excluded. Nothing here creates a verified query.
 */
@ApiTag('ANSWER_FEEDBACK')
@Controller('ontologies/:id/answer-feedback')
export class AnswerFeedbackReviewController {
  constructor(private readonly service: AnswerFeedbackService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({ summary: 'List the answer feedback to review', description: 'The review queue: the answers people rated, with the question, final SQL, rating, reason and comment.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'reviewStatus', required: false, enum: ['none', 'open', 'resolved', 'dismissed'] })
  @ApiQuery({ name: 'rating', required: false, enum: ['up', 'down'] })
  @ApiData(AnswerFeedbackPageSchema, { description: '{ items, total, page, pageSize, totalPages }. Each item carries `review` (the answer review, or null) and `tracesPurged` (retention already deleted the traces of the answer)' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async list(@Param('id', ParseUUIDPipe) id: string, @Query() query: AnswerFeedbackQueueQueryDto) {
    return this.service.listQueue(id, query as any);
  }

  @Patch(':feedbackId')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Set the review status of answer feedback',
    description:
      '`resolved` and `dismissed` record who and when; `open` and `none` clear it. Audited as data_agent.feedback_reviewed (ids and statuses).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'feedbackId', type: String, format: 'uuid' })
  @ApiData(AnswerFeedbackQueueItemSchema, { description: 'The updated queue item' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Feedback not found on this ontology' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('feedbackId', ParseUUIDPipe) feedbackId: string,
    @Body() dto: UpdateAnswerFeedbackReviewDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.updateReview(id, feedbackId, dto.reviewStatus, userId);
  }
}
