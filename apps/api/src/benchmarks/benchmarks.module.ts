import { Module } from '@nestjs/common';
import { ConnectionsModule } from '../connections/connections.module';
import { WarehousePoolModule } from '../connections/pool/warehouse-pool.module';
import { OntologiesModule } from '../ontologies/ontologies.module';
import { DataAgentModule } from '../data-agent/data-agent.module';
import { DiscoveryModule } from '../discovery/discovery.module';
import { SettingsModule } from '../settings/settings.module';
import { SuiteRegistry } from './suites/suite-registry';
import { SuiteInstallService } from './suites/suite-install.service';
import { BenchmarkSuitesController } from './benchmark-suites.controller';
import { TrialExecutor } from './trials/trial-executor.service';
import { ComponentChecksService } from './checks/component-checks.service';
import { BenchmarkChecksController } from './benchmark-checks.controller';
import { BenchmarksService } from './runner/benchmarks.service';
import { LlmModule } from '../llm/llm.module';
import { BenchmarksController } from './benchmarks.controller';
import { BenchmarksApiService } from './api/benchmarks-api.service';
import { BenchmarkTrialTraceService } from './api/benchmark-trial-trace.service';
import { ControlArmService } from './control/control-arm.service';
import { OwnOntologySuiteService } from './own-ontology/own-ontology-suite.service';
import { SemanticModelsModule } from '../semantic-models/semantic-models.module';
import { GeneratedSemanticsService } from './generated/generated-semantics.service';
import { PublicPackService } from './public-packs/public-pack.service';
import { PublicPacksController } from './public-packs/public-packs.controller';

/**
 * Benchmarks (epic #237, docs/specs/BENCHMARKS.md). Suites: registry of the
 * built-in packs (BM.3) and install, restore and uninstall (BM.6). The trial
 * executor (BM.8) runs one trial through the product Data Agent, or through
 * the schema-only control arm (BM.18, `control/`; never exported). The HTTP
 * API of answer benchmarks (BM.11) is `BenchmarksController`. An ontology's
 * own verified queries form the suite `ontology:<id>` (BM.20, `own-ontology/`).
 */
@Module({
  imports: [
    ConnectionsModule,
    WarehousePoolModule,
    OntologiesModule,
    DataAgentModule,
    DiscoveryModule,
    SettingsModule,
    LlmModule,
    SemanticModelsModule,
  ],
  controllers: [BenchmarkSuitesController, BenchmarkChecksController, BenchmarksController, PublicPacksController],
  providers: [
    SuiteRegistry,
    SuiteInstallService,
    TrialExecutor,
    BenchmarksService,
    ComponentChecksService,
    BenchmarksApiService,
    BenchmarkTrialTraceService,
    ControlArmService,
    OwnOntologySuiteService,
    GeneratedSemanticsService,
    PublicPackService,
  ],
  exports: [SuiteRegistry, SuiteInstallService, TrialExecutor, BenchmarksService, GeneratedSemanticsService],
})
export class BenchmarksModule {}
