import { Controller, Get, HttpException, HttpStatus, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Readable } from 'stream';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { RateLimiter } from '../oauth/rate-limiter';
import { ApiTag } from '../openapi/api-tags';
import { ApiData, ApiDownload } from '../openapi/response-schema';
import { AiUsageExportService, EXPORT_MAX_CALLS } from './ai-usage-export.service';
import { AiUsageStatsService, type MyUsage, type UsageSummary, type UsageUsersPage } from './ai-usage-stats.service';
import { AiUsageExportSchema, MyUsageSchema, TokenBudgetSchema, UsageSummarySchema, UsageUsersPageSchema } from './ai-usage.responses';
import { AiUsageExportQueryDto, AiUsageSummaryQueryDto, AiUsageUsersQueryDto, MyAiUsageQueryDto } from './dto/ai-usage-query.dto';
import type { TokenBudget } from './token-budget';
import { TokenBudgetService } from './token-budget.service';

export const EXPORTS_PER_MINUTE = 20;

@ApiTag('AI_USAGE')
@Controller('ai-usage')
export class AiUsageController {
  readonly exportLimiter = new RateLimiter('ai-usage.export', EXPORTS_PER_MINUTE, 60_000);

  constructor(
    private readonly budgets: TokenBudgetService,
    private readonly stats: AiUsageStatsService,
    private readonly exports: AiUsageExportService,
  ) {}

  @Get('summary')
  @Auth({ permissions: [PERMISSIONS.AI_USAGE_READ] })
  @ApiOperation({
    summary: 'Get the AI usage of everyone or of one person',
    description: 'Tokens in total, per day, per feature and per model. Days are UTC days; left out, the period is the last 30 days.',
  })
  @ApiData(UsageSummarySchema, { description: 'The usage of the period' })
  @ApiResponse({ status: 404, description: 'Unknown `userId`' })
  async getSummary(@Query() query: AiUsageSummaryQueryDto): Promise<UsageSummary> {
    return this.stats.getSummary(query);
  }

  @Get('users')
  @Auth({ permissions: [PERMISSIONS.AI_USAGE_READ] })
  @ApiOperation({
    summary: 'List the AI usage by person',
    description: 'People with usage in the period, most tokens first. The calls without a person are one last item.',
  })
  @ApiData(UsageUsersPageSchema, { description: 'A page of people' })
  async getUsers(@Query() query: AiUsageUsersQueryDto): Promise<UsageUsersPage> {
    return this.stats.getUsers(query);
  }

  @Get('export')
  @Auth({ permissions: [PERMISSIONS.AI_USAGE_READ] })
  @ApiOperation({
    summary: 'Download the AI usage as CSV or JSON',
    description:
      'One row per person and day (`daily`), also per feature, provider and model (`daily_feature_model`), or per model call, newest first ' +
      `(\`calls\`, at most ${EXPORT_MAX_CALLS} rows). Token counts only. Sent as an attachment, not in the { data } envelope. ` +
      `${EXPORTS_PER_MINUTE} exports per person per minute. Audited as ai_usage.exported.`,
  })
  @ApiDownload(
    { 'text/csv': null, 'application/json': AiUsageExportSchema },
    {
      description: 'The file',
      headers: {
        'X-AI-Usage-Count': { description: 'Rows in the file', schema: { type: 'integer' } },
        'X-AI-Usage-Total': { description: 'Rows that matched', schema: { type: 'integer' } },
        'X-AI-Usage-Truncated': { description: 'true when more rows matched than the file holds', schema: { type: 'string' } },
      },
    },
  )
  @ApiResponse({ status: 404, description: 'Unknown `userId`' })
  @ApiResponse({ status: 429, description: 'Too many exports (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async export(@Query() query: AiUsageExportQueryDto, @CurrentUser('id') userId: string, @Res() res: FastifyReply) {
    const limit = await this.exportLimiter.hit(userId);
    if (!limit.allowed) {
      res.header('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException({ code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const file = await this.exports.export(userId, query);
    return res
      .status(200)
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `attachment; filename="${file.filename}"`)
      .header('Cache-Control', 'no-store')
      .header('X-AI-Usage-Count', String(file.count))
      .header('X-AI-Usage-Total', String(file.total))
      .header('X-AI-Usage-Truncated', String(file.truncated))
      .send(Readable.from(file.chunks, { objectMode: false }));
  }

  @Get('me')
  @Auth()
  @ApiOperation({ summary: 'Get your own AI usage', description: 'Your tokens in total, per day, per feature and per model, and your daily token budget.' })
  @ApiData(MyUsageSchema, { description: 'Your usage of the period' })
  async getOwnUsage(@CurrentUser('id') userId: string, @Query() query: MyAiUsageQueryDto): Promise<MyUsage> {
    return this.stats.getOwnUsage(userId, query);
  }

  @Get('me/budget')
  @Auth()
  @ApiOperation({ summary: 'Get your own daily token budget', description: 'Your cap, if any, and the tokens counted toward it today (UTC).' })
  @ApiData(TokenBudgetSchema, { description: 'Your budget' })
  async getOwnBudget(@CurrentUser('id') userId: string): Promise<TokenBudget> {
    return this.budgets.getBudget(userId);
  }

  @Get('users/:userId/budget')
  @Auth({ permissions: [PERMISSIONS.AI_USAGE_READ] })
  @ApiOperation({ summary: 'Get the daily token budget of a user', description: 'The same as your own budget, for one person.' })
  @ApiParam({ name: 'userId', type: String, format: 'uuid' })
  @ApiData(TokenBudgetSchema, { description: 'The budget of the user' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async getUserBudget(@Param('userId', ParseUUIDPipe) userId: string): Promise<TokenBudget> {
    return this.budgets.getBudget(userId);
  }
}
