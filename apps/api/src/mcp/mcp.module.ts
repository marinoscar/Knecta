import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DataAgentModule } from '../data-agent/data-agent.module';
import { OntologiesModule } from '../ontologies/ontologies.module';
import { SettingsModule } from '../settings/settings.module';
import { PrismaModule } from '../prisma/prisma.module';
import { McpController } from './mcp.controller';
import { McpServerService } from './mcp-server.service';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpToolsService } from './mcp-tools.service';
import { McpSessionsService } from './mcp-sessions.service';
import { McpSessionsSweepTask } from './mcp-sessions.task';
import { McpSettingsService } from './mcp-settings.service';
import { McpMetricsService } from './mcp-metrics.service';
import { McpClock } from './mcp-clock';

@Module({
  imports: [
    AuthModule,
    DataAgentModule,
    OntologiesModule,
    SettingsModule,
    PrismaModule,
  ],
  controllers: [McpController],
  providers: [
    McpServerService,
    McpToolsService,
    McpSessionsService,
    McpSessionsSweepTask,
    McpSettingsService,
    McpMetricsService,
    McpClock,
    McpAuthGuard,
  ],
  // The OAuth module calls McpSessionsService.closeForGrant when a grant is revoked
  exports: [McpSessionsService],
})
export class McpModule {}
