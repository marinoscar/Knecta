import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CatalogCacheModule } from '../connections/catalog-cache/catalog-cache.module';
import { StorageProvidersModule } from '../storage/providers/storage-providers.module';
import { DataImportsService } from './data-imports.service';
import { DataImportsController } from './data-imports.controller';
import { DataImportsStreamController } from './data-imports-stream.controller';
import { LiveImportRunsService } from './live-import-runs.service';
import { ImportFileReader } from './import-file-reader.service';

@Module({
  imports: [PrismaModule, StorageProvidersModule, CatalogCacheModule],
  controllers: [DataImportsController, DataImportsStreamController],
  providers: [DataImportsService, LiveImportRunsService, ImportFileReader],
  exports: [DataImportsService],
})
export class DataImportsModule {}
