import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';
import { LlmModule } from '../llm/llm.module';
import { OntologiesController } from './ontologies.controller';
import { OntologiesService } from './ontologies.service';
import { NeoOntologyService } from './neo-ontology.service';
import { GraphSlicesController } from './graph-slices.controller';
import { GraphSlicesService } from './graph-slices.service';
import { DataLinkService } from './data-link.service';
import { OntologyDataLinkController } from './data-link.controller';
import { ModelOntologiesController } from './model-ontologies.controller';
import { SemanticModelSourcesModule } from '../semantic-models/sources/semantic-model-sources.module';
import { JoinPathResolverService } from './join-paths/join-path-resolver.service';
import { GroundingService } from './grounding/grounding.service';
import { BusinessTermsReader } from './grounding/business-terms.reader';
import { ValueIndexReadService } from './value-index/value-index-read.service';
import { ValueIndexService } from './value-index/value-index.service';
import { DiscoveryModule } from '../discovery/discovery.module';
import { VerifiedQueriesController } from './verified-queries/verified-queries.controller';
import { VerifiedQueriesService } from './verified-queries/verified-queries.service';
import { VerifiedQueryAnswersService } from './verified-queries/verified-query-answers.service';
import { BusinessOntologyController, OntologyExcelTemplateController } from './business/business-ontology.controller';
import { OntologyExcelService } from './business/excel/ontology-excel.service';
import { OntologyDocumentImportService } from './business/document/ontology-document-import.service';
import { OntologyExcelImportService } from './business/excel/ontology-excel-import.service';
import { ExcelJobsModule } from '../excel-jobs/excel-jobs.module';
import { OntologyPackageController } from './package/ontology-package.controller';
import { OntologyPackageService } from './package/ontology-package.service';
import { OntologyPackageImportController } from './package/ontology-package-import.controller';
import { OntologyPackageImportService } from './package/ontology-package-import.service';
import { OntologyPackageImportTask } from './package/ontology-package-import.task';
import { PackageProcess } from './package/package-process';
import { SemanticModelsModule } from '../semantic-models/semantic-models.module';
import { BusinessOntologyService } from './business/business-ontology.service';
import { BusinessItemsReader } from './business/business-items';
import { BusinessOntologyReadService } from './business/business-ontology-read.service';
import { BusinessProjectionService } from './business/business-projection.service';
import { BusinessSeedService } from './business/business-seed.service';
import { BusinessSlicesService } from './business/business-slices.service';
import { BusinessSearchService } from './business/business-search.service';
import { DomainSuggestionService } from './business/domain-suggestion.service';
import { MappingSuggestionService } from './business/mapping-suggestions/mapping-suggestion.service';
import { OntologyBuildService } from './build/ontology-build.service';
import { DeletionPreviewController } from './deletion/deletion-preview.controller';
import { DeletionPreviewService } from './deletion/deletion-preview.service';
import { OntologyDeletionService } from './deletion/ontology-deletion.service';
import { OntologyDeletionStore } from './deletion/ontology-deletion.store';
import { StarterQuestionsService } from './suggestions/starter-questions.service';
import { HistoryPinsService } from '../change-history/history-pins.service';
import { BusinessHistoryController } from './business/history/business-history.controller';
import { BusinessHistoryService } from './business/history/business-history.service';

// VerifiedQueriesService is deliberately not exported (DA2.15): only its
// controller writes verified queries. Likewise BusinessOntologyService (BO.4):
// only its controller and BusinessSeedService (BO.5) write the business layer;
// BusinessOntologyReadService is the exported read surface, with the
// read-only BusinessSlicesService and BusinessSearchService (DA4.9).
// DomainSuggestionService (SMQ.20) is not exported either: only the business
// controller reaches it, and it makes the one model call of this module
// (LlmModule imports PrismaModule and SettingsModule only, so there is no import cycle).
// SemanticModelsModule gives the package import (OSL.11) its new models from a file; it does not import this module.
// MappingSuggestionService (BF.9) likewise: only the business controller reaches it. It calls no model.
@Module({
  imports: [PrismaModule, SettingsModule, DiscoveryModule, LlmModule, ExcelJobsModule, SemanticModelSourcesModule, SemanticModelsModule],
  controllers: [OntologyPackageImportController, OntologiesController, GraphSlicesController, VerifiedQueriesController, BusinessOntologyController, OntologyExcelTemplateController, BusinessHistoryController, DeletionPreviewController, OntologyDataLinkController, ModelOntologiesController, OntologyPackageController],
  providers: [
    OntologiesService,
    NeoOntologyService,
    GraphSlicesService,
    DataLinkService,
    JoinPathResolverService,
    GroundingService,
    BusinessTermsReader,
    ValueIndexService,
    ValueIndexReadService,
    VerifiedQueriesService,
    VerifiedQueryAnswersService,
    StarterQuestionsService,
    BusinessOntologyService,
    BusinessOntologyReadService,
    BusinessProjectionService,
    BusinessSeedService,
    BusinessSlicesService,
    BusinessItemsReader,
    BusinessSearchService,
    BusinessHistoryService,
    HistoryPinsService,
    DomainSuggestionService,
    MappingSuggestionService,
    OntologyExcelService,
    OntologyExcelImportService,
    OntologyDocumentImportService,
    OntologyPackageService,
    OntologyPackageImportService,
    OntologyPackageImportTask,
    PackageProcess,
    OntologyBuildService,
    DeletionPreviewService,
    OntologyDeletionStore,
    OntologyDeletionService,
  ],
  exports: [
    OntologiesService,
    NeoOntologyService,
    JoinPathResolverService,
    GroundingService,
    ValueIndexService,
    BusinessOntologyReadService,
    BusinessProjectionService,
    // Read-only slices and search, for the research scope stage (DA4.9, #342).
    BusinessSlicesService,
    BusinessSearchService,
    // The items of a business model and which have no data, for the data gaps (BF.7, #1234): read-only
    BusinessItemsReader,
    // Starter questions of a new chat (DA4.22, #356): reads verified queries, never writes them
    StarterQuestionsService,
    // Which answers a verified query was saved from (ANS.2, #973): ids and status, read-only
    VerifiedQueryAnswersService,
  ],
})
export class OntologiesModule {}
