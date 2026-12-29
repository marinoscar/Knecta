import { Module } from '@nestjs/common';
import { DiscoveryModule } from '../../discovery/discovery.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { SettingsModule } from '../../settings/settings.module';
import { QueryHistoryController } from './query-history.controller';
import { QueryHistoryService } from './query-history.service';

@Module({
  imports: [PrismaModule, DiscoveryModule, SettingsModule],
  controllers: [QueryHistoryController],
  providers: [QueryHistoryService],
  exports: [QueryHistoryService],
})
export class QueryHistoryModule {}
