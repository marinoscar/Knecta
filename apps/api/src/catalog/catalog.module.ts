import { Module } from '@nestjs/common';
import { CatalogCacheModule } from '../connections/catalog-cache/catalog-cache.module';
import { DiscoveryModule } from '../discovery/discovery.module';
import { PrismaModule } from '../prisma/prisma.module';
import { QueryHistoryModule } from '../connections/query-history/query-history.module';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogUsageService } from './catalog-usage.service';

@Module({
  imports: [PrismaModule, DiscoveryModule, CatalogCacheModule, QueryHistoryModule],
  controllers: [CatalogController],
  providers: [CatalogService, CatalogUsageService],
  exports: [CatalogService],
})
export class CatalogModule {}
