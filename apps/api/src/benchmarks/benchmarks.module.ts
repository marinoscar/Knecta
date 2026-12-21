import { Module } from '@nestjs/common';
import { ConnectionsModule } from '../connections/connections.module';
import { WarehousePoolModule } from '../connections/pool/warehouse-pool.module';
import { OntologiesModule } from '../ontologies/ontologies.module';
import { SuiteRegistry } from './suites/suite-registry';
import { SuiteInstallService } from './suites/suite-install.service';
import { BenchmarkSuitesController } from './benchmark-suites.controller';

/**
 * Benchmarks (epic #237, docs/specs/BENCHMARKS.md). Suites: registry of the
 * built-in packs (BM.3) and install, restore and uninstall (BM.6).
 */
@Module({
  imports: [ConnectionsModule, WarehousePoolModule, OntologiesModule],
  controllers: [BenchmarkSuitesController],
  providers: [SuiteRegistry, SuiteInstallService],
  exports: [SuiteRegistry, SuiteInstallService],
})
export class BenchmarksModule {}
