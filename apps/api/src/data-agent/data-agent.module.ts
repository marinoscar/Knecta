import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { LlmModule } from '../llm/llm.module';
import { EmbeddingModule } from '../embedding/embedding.module';
import { NeoGraphModule } from '../neo-graph/neo-graph.module';
import { OntologiesModule } from '../ontologies/ontologies.module';
import { OntologyDoctorModule } from '../ontologies/doctor/ontology-doctor.module';
import { DiscoveryModule } from '../discovery/discovery.module';
import { SandboxModule } from '../sandbox/sandbox.module';
import { SettingsModule } from '../settings/settings.module';
import { DataAgentController } from './data-agent.controller';
import { AgentStreamController } from './agent-stream.controller';
import { DataAgentService } from './data-agent.service';
import { LiveAnswersService } from './live-answers.service';
import { DataAgentAgentService } from './agent/agent.service';
import { AnswerFeedbackService } from './feedback/answer-feedback.service';
import { AnswerReviewService } from './feedback/answer-review.service';
import { AnswerReviewController } from './feedback/answer-review.controller';
import { ResearchRunRegistry } from './agent/research/run-registry';
import { DiagnosticsService } from './diagnostics/diagnostics.service';
import { DiagnosticsExportService } from './diagnostics/diagnostics-export.service';
import { DiagnosticsController } from './diagnostics/diagnostics.controller';
import { TraceRetentionService } from './diagnostics/trace-retention.service';
import { TraceRetentionTask } from './diagnostics/trace-retention.task';
import { AdminDiagnosticsService } from './diagnostics/admin-diagnostics.service';
import { AdminDiagnosticsController } from './diagnostics/admin-diagnostics.controller';
import { DiagnosticsExportLimiter } from './diagnostics/export-limiter';
import { DiagnosticsEnabledGuard } from './diagnostics/diagnostics-enabled.guard';
import { AnswersService } from './answers/answers.service';
import { AnswersExportController } from './answers/answers-export.controller';
import { AnswersController } from './answers/answers.controller';
import { AnswerSuggestionsController } from './usage/answer-suggestions.controller';
import { AnswerSuggestionsService } from './usage/answer-suggestions.service';
import { DataGapsService } from './agent/partial-answer/data-gaps.service';
import { AnswerUsageRecorder } from './usage/answer-usage.recorder';
import { AnswerUsageController } from './usage/answer-usage.controller';
import { AnswerUsageService } from './usage/answer-usage.service';
import { DataGapsController } from './usage/data-gaps.controller';
import { DataGapsListService } from './usage/data-gaps.service';
import { UsageEnabledGuard } from './usage/usage-enabled.guard';
import { UsageGroupsReader } from './usage/usage-groups.reader';
import { UsageModelFactsReader } from './usage/usage-model-facts';
import { AnswerUsageJobsController } from './usage/usage-rebuild.controller';
import { UsageRebuildService } from './usage/usage-rebuild.service';
import { UsageRebuildWorker } from './usage/usage-rebuild.worker';
import { UsageRetentionService } from './usage/usage-retention.service';
import { UsageRetentionTask } from './usage/usage-retention.task';
import {
  AnswerFeedbackController,
  AnswerFeedbackReviewController,
} from './feedback/answer-feedback.controller';

@Module({
  imports: [
    PrismaModule,
    LlmModule,
    EmbeddingModule,
    NeoGraphModule,
    OntologiesModule,
    // DoctorReadService only (OD.17, #585): the source changes guard
    OntologyDoctorModule,
    DiscoveryModule,
    SandboxModule,
    SettingsModule,
  ],
  controllers: [
    DataAgentController,
    AgentStreamController,
    AnswerFeedbackController,
    AnswerFeedbackReviewController,
    AnswerReviewController,
    DiagnosticsController,
    AdminDiagnosticsController,
    // Before AnswersController: `answers/export`, `answers/usage` and `answers/suggestions` are not message ids
    AnswersExportController,
    AnswerUsageController,
    AnswerSuggestionsController,
    AnswerUsageJobsController,
    DataGapsController,
    AnswersController,
  ],
  // ResearchRunRegistry (DA4.15): the in-process Deep research runs, for "Answer now"
  // DiagnosticsService (DIAG.2, #516): builds diagnostic bundles; its callers check access
  // DiagnosticsExportService (DIAG.3, #517): the owner's downloads (switch, ownership, audit)
  // TraceRetentionService and its daily task (DIAG.5, #519): delete message traces after the retention period
  // AdminDiagnosticsService (DIAG.4, #518): the administrator's list and export per ontology (data_agent:diagnostics)
  // AnswersService (ANS.2, #973): the answers of an ontology with their questions, and one answer; not exported
  // AnswerReviewService (DIAG2.3, #545): the reviewers' diagnosis of an answer; not exported
  // LiveAnswersService (#819): signs of life of running answers, and the end of those a stopped process left behind
  // AnswerUsageRecorder (QU.3, #1054): records what an ended answer used; the agent does not know it
  // DataGapsService (BF.6, #1233): business attributes a question needed that have no data; not exported
  // AnswerUsageService, UsageGroupsReader (QU.5, #1056): the figures and question groups of the Questions tab; not exported
  // AnswerSuggestionsService (QU.6, #1057): suggested verified queries and their dismissals; it never writes a verified query; not exported
  // DataGapsListService (BF.7, #1234): what the questions needed and the data does not have; not exported
  // UsageRebuildService and UsageRetentionService (QU.4, #1055): usage records of stored answers, and the end of old ones
  providers: [
    DataAgentService,
    LiveAnswersService,
    DataAgentAgentService,
    AnswerFeedbackService,
    AnswerReviewService,
    ResearchRunRegistry,
    DiagnosticsService,
    DiagnosticsExportService,
    TraceRetentionService,
    TraceRetentionTask,
    AdminDiagnosticsService,
    DiagnosticsEnabledGuard,
    DiagnosticsExportLimiter,
    AnswersService,
    AnswerUsageRecorder,
    DataGapsService,
    UsageModelFactsReader,
    UsageEnabledGuard,
    AnswerUsageService,
    DataGapsListService,
    UsageGroupsReader,
    AnswerSuggestionsService,
    UsageRebuildWorker,
    UsageRebuildService,
    UsageRetentionService,
    UsageRetentionTask,
  ],
  exports: [DataAgentService, LiveAnswersService, DataAgentAgentService, DiagnosticsService, TraceRetentionService],
})
export class DataAgentModule {}
