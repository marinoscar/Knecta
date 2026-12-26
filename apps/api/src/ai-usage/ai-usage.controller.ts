import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { TokenBudgetSchema } from './ai-usage.responses';
import type { TokenBudget } from './token-budget';
import { TokenBudgetService } from './token-budget.service';

@ApiTag('AI_USAGE')
@Controller('ai-usage')
export class AiUsageController {
  constructor(private readonly budgets: TokenBudgetService) {}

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
