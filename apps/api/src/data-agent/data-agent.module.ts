import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { LlmModule } from '../llm/llm.module';
import { EmbeddingModule } from '../embedding/embedding.module';
import { NeoGraphModule } from '../neo-graph/neo-graph.module';
import { OntologiesModule } from '../ontologies/ontologies.module';
import { DiscoveryModule } from '../discovery/discovery.module';
import { SandboxModule } from '../sandbox/sandbox.module';
import { SettingsModule } from '../settings/settings.module';
import { DataAgentController } from './data-agent.controller';
import { AgentStreamController } from './agent-stream.controller';
import { DataAgentService } from './data-agent.service';
import { DataAgentAgentService } from './agent/agent.service';
import { AnswerFeedbackService } from './feedback/answer-feedback.service';
import { ResearchRunRegistry } from './agent/research/run-registry';
import { DiagnosticsService } from './diagnostics/diagnostics.service';
import { DiagnosticsExportService } from './diagnostics/diagnostics-export.service';
import { DiagnosticsController } from './diagnostics/diagnostics.controller';
import { TraceRetentionService } from './diagnostics/trace-retention.service';
import { TraceRetentionTask } from './diagnostics/trace-retention.task';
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
    DiscoveryModule,
    SandboxModule,
    SettingsModule,
  ],
  controllers: [
    DataAgentController,
    AgentStreamController,
    AnswerFeedbackController,
    AnswerFeedbackReviewController,
    DiagnosticsController,
  ],
  // ResearchRunRegistry (DA4.15): the in-process Deep research runs, for "Answer now"
  // DiagnosticsService (DIAG.2, #516): builds diagnostic bundles; its callers check access
  // DiagnosticsExportService (DIAG.3, #517): the owner's downloads (switch, ownership, audit)
  // TraceRetentionService and its daily task (DIAG.5, #519): delete message traces after the retention period
  providers: [
    DataAgentService,
    DataAgentAgentService,
    AnswerFeedbackService,
    ResearchRunRegistry,
    DiagnosticsService,
    DiagnosticsExportService,
    TraceRetentionService,
    TraceRetentionTask,
  ],
  exports: [DataAgentService, DataAgentAgentService, DiagnosticsService, TraceRetentionService],
})
export class DataAgentModule {}
