import { Module } from '@nestjs/common';
import { CatalogCacheModule } from '../connections/catalog-cache/catalog-cache.module';
import { DiscoveryModule } from '../discovery/discovery.module';
import { PrismaModule } from '../prisma/prisma.module';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';

@Module({
  imports: [PrismaModule, DiscoveryModule, CatalogCacheModule],
  controllers: [CatalogController],
  providers: [CatalogService],
  exports: [CatalogService],
})
export class CatalogModule {}
