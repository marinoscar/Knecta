import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CatalogModule } from '../catalog/catalog.module';
import { DiscoveryModule } from '../discovery/discovery.module';
import { LlmModule } from '../llm/llm.module';
import { SettingsModule } from '../settings/settings.module';
import { SemanticModelsController } from './semantic-models.controller';
import { AgentStreamController } from './agent-stream.controller';
import { SemanticRunJobs } from './runs/semantic-run-jobs.service';
import { SemanticModelDeletionService } from './deletion/semantic-model-deletion.service';
import { SemanticModelDeletionStore } from './deletion/semantic-model-deletion.store';
import { SemanticModelsService } from './semantic-models.service';
import { AgentService } from './agent/agent.service';
import { OsiSpecService } from './agent/osi';
import { SemanticModelElementsController } from './elements/semantic-model-elements.controller';
import { SemanticModelElementsService } from './elements/semantic-model-elements.service';
import { SemanticModelInterchangeService } from './interchange/semantic-model-interchange.service';
import { ModelFromFileService } from './interchange/model-from-file.service';
import { RelationshipRecheckController } from './elements/relationship-recheck.controller';
import { RelationshipRecheckService } from './elements/relationship-recheck.service';
import { MetricRecheckService } from './elements/metric-recheck.service';
import { ElementAuthoringController } from './elements/element-authoring.controller';
import { ElementAuthoringService } from './elements/element-authoring.service';
import { ElementCheckService } from './elements/element-check.service';
import { FieldRemapController } from './elements/field-remap.controller';
import { FieldRemapService } from './elements/field-remap.service';
import { SemanticModelRegenerationController } from './regeneration/regeneration.controller';
import { SemanticModelRegenerationService } from './regeneration/regeneration.service';
import { SemanticModelDomainsController } from './domains/semantic-model-domains.controller';
import { SemanticModelDomainsService } from './domains/semantic-model-domains.service';
import { ContextMeasureController } from './context/context-measure.controller';
import { ContextMeasureService } from './context/context-measure.service';
import { LargeBodyModule } from '../common/body-limit/large-body.module';
import { GenerationContextController } from './context/generation-context.controller';
import { ContextImpactService } from './context/context-impact.service';
import { GenerationContextService } from './context/generation-context.service';
import { ContextFilesController, DraftContextFilesController } from './context/context-files.controller';
import { ContextFilesService } from './context/context-files.service';
import { DraftContextService } from './context/draft-context.service';
import { RunContextService } from './context/run-context.service';
import { ModelDraftsController } from './model-drafts/model-drafts.controller';
import { DraftDocumentTablesService } from './model-drafts/draft-document-tables.service';
import { ModelDraftsService } from './model-drafts/model-drafts.service';
import { ModelDraftRetentionTask } from './model-drafts/model-draft-retention.task';
import { ContextSectionsService } from './context/sections/context-sections.service';
import { ContextFileRetentionTask } from './context/context-file-retention.task';
import { DocumentProcess } from '../common/documents/document-process';
import { SuggestionsController } from './suggestions/suggestions.controller';
import { SuggestionsService } from './suggestions/suggestions.service';
import { SynonymJobsService } from './suggestions/synonym-jobs.service';
import { SynonymJobRetentionTask } from './suggestions/synonym-job-retention.task';
import { DraftsController } from './drafts/drafts.controller';
import { DraftsService } from './drafts/drafts.service';
import { AuthoringTablesController } from './authoring-tables/authoring-tables.controller';
import { AuthoringTablesService } from './authoring-tables/authoring-tables.service';
import { EvidenceController } from './evidence/evidence.controller';
import { EvidenceStore } from './evidence/evidence-store';
import { RunHistoryService } from './evidence/run-history.service';
import { EvidenceSummaryService } from './evidence/evidence-summary.service';
import { ModelConnections } from './access/model-connections';
import { SchemaTablesService } from './context/schema-tables.service';
import { CatalogCacheModule } from '../connections/catalog-cache/catalog-cache.module';
import { ModelContextService } from './context/model-context.service';
import { RunContextCheckService } from './context/run-context-check.service';
import { SemanticModelSourcesModule } from './sources/semantic-model-sources.module';
import { DatasetQueryTestController } from './dataset-queries/dataset-query-test.controller';
import { DatasetQueryTestService } from './dataset-queries/dataset-query-test.service';
import { DatasetQueryCheckService } from './dataset-queries/dataset-query-check.service';
import { DatasetColumnsService } from './elements/dataset-columns.service';
import { SourceChoiceService } from './sources/source-choice';
import { TimeFlagFixService } from './time-flags/time-flag-fix.service';
import { DatasetQueryDraftController } from './dataset-queries/dataset-query-draft.controller';
import { DatasetQueryDraftService } from './dataset-queries/dataset-query-draft.service';
import { SemanticModelTraceRetentionService } from './trace-retention/semantic-model-trace-retention.service';
import { SemanticModelTraceRetentionTask } from './trace-retention/semantic-model-trace-retention.task';
import { HistoryPinsService } from '../change-history/history-pins.service';
import { ElementRestoreController } from './history/element-restore.controller';
import { ElementRestoreService } from './history/element-restore.service';
import { ModelRestoreController } from './history/model-restore.controller';
import { ModelRestoreService } from './history/model-restore.service';
import { SemanticModelHistoryController } from './history/semantic-model-history.controller';
import { SemanticModelHistoryService } from './history/semantic-model-history.service';
import { ExcelJobsModule } from '../excel-jobs/excel-jobs.module';
import { SemanticModelExcelController } from './excel/semantic-model-excel.controller';
import { SemanticModelDocumentController } from './document/semantic-model-document.controller';
import { SemanticModelDocumentImportService } from './document/semantic-model-document-import.service';
import { SemanticModelDocumentNewModelService } from './document/semantic-model-document-new-model.service';
import { SemanticModelExcelService } from './excel/semantic-model-excel.service';
import { SemanticModelExcelImportService } from './excel/semantic-model-excel-import.service';
import { SemanticModelExcelNewModelService } from './excel/semantic-model-excel-new-model.service';

@Module({
  imports: [PrismaModule, CatalogModule, DiscoveryModule, LlmModule, SettingsModule, LargeBodyModule, ExcelJobsModule, CatalogCacheModule, SemanticModelSourcesModule],
  controllers: [
    // Before the routes of one model, whose id `drafts` is not
    ModelDraftsController,
    DraftContextFilesController,
    SemanticModelsController,
    AgentStreamController,
    SemanticModelElementsController,
    RelationshipRecheckController,
    ElementAuthoringController,
    FieldRemapController,
    SemanticModelRegenerationController,
    SemanticModelDomainsController,
    ContextMeasureController,
    GenerationContextController,
    ContextFilesController,
    SuggestionsController,
    DraftsController,
    AuthoringTablesController,
    DatasetQueryDraftController,
    DatasetQueryTestController,
    SemanticModelHistoryController,
    ElementRestoreController,
    ModelRestoreController,
    SemanticModelExcelController,
    SemanticModelDocumentController,
    EvidenceController,
  ],
  providers: [
    SemanticModelDeletionStore,
    SemanticModelDeletionService,
    SemanticRunJobs,
    SemanticModelsService,
    AgentService,
    OsiSpecService,
    SemanticModelElementsService,
    SemanticModelInterchangeService,
    ModelFromFileService,
    RelationshipRecheckService,
    MetricRecheckService,
    ElementAuthoringService,
    ElementCheckService,
    FieldRemapService,
    SemanticModelRegenerationService,
    SemanticModelDomainsService,
    GenerationContextService,
    ContextImpactService,
    DocumentProcess,
    ContextFilesService,
    ContextFileRetentionTask,
    DraftContextService,
    RunContextService,
    ModelDraftsService,
    DraftDocumentTablesService,
    ModelDraftRetentionTask,
    ContextSectionsService,
    ContextMeasureService,
    SuggestionsService,
    SynonymJobsService,
    SynonymJobRetentionTask,
    DraftsService,
    AuthoringTablesService,
    DatasetQueryTestService,
    DatasetQueryCheckService,
    DatasetColumnsService,
    TimeFlagFixService,
    ModelConnections,
    EvidenceStore,
    RunHistoryService,
    EvidenceSummaryService,
    RunContextCheckService,
    SchemaTablesService,
    ModelContextService,
    DatasetQueryDraftService,
    SourceChoiceService,
    SemanticModelTraceRetentionService,
    SemanticModelTraceRetentionTask,
    SemanticModelHistoryService,
    ElementRestoreService,
    ModelRestoreService,
    HistoryPinsService,
    SemanticModelExcelService,
    SemanticModelExcelImportService,
    SemanticModelExcelNewModelService,
    SemanticModelDocumentImportService,
    SemanticModelDocumentNewModelService,
  ],
  exports: [
    SemanticModelsService,
    SemanticModelDeletionService,
    AgentService,
    SemanticModelElementsService,
    SemanticModelSourcesModule,
    // The sample data an administrator installs (#1007) makes its model from the file Knecta ships
    ModelFromFileService,
  ],
})
export class SemanticModelsModule {}
