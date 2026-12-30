import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ZodValidationPipe } from 'nestjs-zod';

import { PrismaModule } from './prisma/prisma.module';
import { SharedLimitsModule } from './common/shared-limits/shared-limits.module';
import { NeoGraphModule } from './neo-graph/neo-graph.module';
import { CommonModule } from './common/common.module';
import { JobsModule } from './common/jobs/jobs.module';
import { MyJobsModule } from './jobs/my-jobs.module';
import { ExcelJobsModule } from './excel-jobs/excel-jobs.module';
import { AuthModule } from './auth/auth.module';
import { AccessModule } from './access/access.module';
import { UsersModule } from './users/users.module';
import { GroupsModule } from './groups/groups.module';
import { AccessSubjectsModule } from './access/subjects/access-subjects.module';
import { SettingsModule } from './settings/settings.module';
import { HealthModule } from './health/health.module';
import { AboutModule } from './about/about.module';
import { AuthStatusModule } from './auth-status/auth-status.module';
import { AllowlistModule } from './allowlist/allowlist.module';
import { DeviceAuthModule } from './device-auth/device-auth.module';
import { StorageModule } from './storage/storage.module';
import { ConnectionsModule } from './connections/connections.module';
import { QueryHistoryModule } from './connections/query-history/query-history.module';
import { DiscoveryModule } from './discovery/discovery.module';
import { CatalogModule } from './catalog/catalog.module';
import { LlmModule } from './llm/llm.module';
import { EmbeddingModule } from './embedding/embedding.module';
import { SandboxModule } from './sandbox/sandbox.module';
import { LoggerModule } from './common/logger/logger.module';
import { TestAuthModule } from './test-auth/test-auth.module';
import { SemanticModelsModule } from './semantic-models/semantic-models.module';
import { OntologiesModule } from './ontologies/ontologies.module';
import { ChangeHistoryModule } from './change-history/change-history.module';
import { OntologyDoctorModule } from './ontologies/doctor/ontology-doctor.module';
import { DataAgentModule } from './data-agent/data-agent.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OAuthModule } from './oauth/oauth.module';
import { McpModule } from './mcp/mcp.module';
import { DataImportsModule } from './data-imports/data-imports.module';
import { PatModule } from './pat/pat.module';
import { SampleDataModule } from './sample-data/sample-data.module';
import { BenchmarksModule } from './benchmarks/benchmarks.module';
import { HomeModule } from './home/home.module';
import { ApiDocsModule } from './openapi/api-docs.module';

import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';

import configuration from './config/configuration';

@Module({
  imports: [
    // Configuration
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),

    // Scheduling (must be at root level for NestJS 11)
    ScheduleModule.forRoot(),

    // Event emitter for async events
    EventEmitterModule.forRoot(),

    // Database
    PrismaModule,
    // Limits, lockouts and replay checks of every API process (#1406)
    SharedLimitsModule,
    NeoGraphModule,

    // Logger
    LoggerModule,

    // Feature modules
    CommonModule,
    JobsModule,
    AuthModule,
    AccessModule,
    UsersModule,
    GroupsModule,
    AccessSubjectsModule,
    SettingsModule,
    HealthModule,
    AboutModule,
    AuthStatusModule,
    AllowlistModule,
    DeviceAuthModule,
    StorageModule,
    ConnectionsModule,
    QueryHistoryModule,
    DiscoveryModule,
    CatalogModule,
    LlmModule,
    EmbeddingModule,
    SandboxModule,
    SemanticModelsModule,
    OntologiesModule,
    ChangeHistoryModule,
    OntologyDoctorModule,
    DataAgentModule,
    NotificationsModule,
    OAuthModule,
    McpModule,
    DataImportsModule,
    PatModule,
    BenchmarksModule,
    SampleDataModule,
    HomeModule,
    MyJobsModule,
    ExcelJobsModule,
    ApiDocsModule,

    // Test modules (non-production only)
    ...(process.env.NODE_ENV !== 'production' ? [TestAuthModule] : []),
  ],
  providers: [
    // Global validation pipe (Zod)
    {
      provide: APP_PIPE,
      useClass: ZodValidationPipe,
    },
    // Global exception filter
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
    // Global logging interceptor
    {
      provide: APP_INTERCEPTOR,
      useClass: LoggingInterceptor,
    },
    // Global response transform interceptor
    {
      provide: APP_INTERCEPTOR,
      useClass: TransformInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(RequestIdMiddleware)
      .forRoutes('*');
  }
}
