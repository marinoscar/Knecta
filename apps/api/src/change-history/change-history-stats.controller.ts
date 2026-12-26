import { Controller, Get } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { PrismaService } from '../prisma/prisma.service';
import { readHistoryStats, type HistoryStats } from './change-reads';
import { HistoryStatsSchema } from './history.responses';

/** CH.10 (#1171): what change history stores, for the page that sets how long it is kept. Counts only. */
@ApiTag('CHANGE_HISTORY')
@Controller('change-history')
export class ChangeHistoryStatsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('stats')
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_READ] })
  @ApiOperation({ summary: 'Get how much change history is stored', description: 'Of all semantic models and business ontologies together. Counts only.' })
  @ApiData(HistoryStatsSchema, { description: 'The counts and the size' })
  stats(): Promise<HistoryStats> {
    return readHistoryStats(this.prisma);
  }
}
