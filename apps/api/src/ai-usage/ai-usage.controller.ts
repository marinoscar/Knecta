import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { AiUsageStatsService, type MyUsage, type UsageSummary, type UsageUsersPage } from './ai-usage-stats.service';
import { MyUsageSchema, TokenBudgetSchema, UsageSummarySchema, UsageUsersPageSchema } from './ai-usage.responses';
import { AiUsageSummaryQueryDto, AiUsageUsersQueryDto, MyAiUsageQueryDto } from './dto/ai-usage-query.dto';
import type { TokenBudget } from './token-budget';
import { TokenBudgetService } from './token-budget.service';

@ApiTag('AI_USAGE')
@Controller('ai-usage')
export class AiUsageController {
  constructor(
    private readonly budgets: TokenBudgetService,
    private readonly stats: AiUsageStatsService,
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
