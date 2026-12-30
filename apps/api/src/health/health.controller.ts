import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { isDraining } from '../common/shutdown';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  HealthCheckResult,
} from '@nestjs/terminus';
import { Public } from '../auth/decorators/public.decorator';
import { DatabaseHealthIndicator } from './indicators/database.indicator';
import { Neo4jHealthIndicator } from './indicators/neo4j.indicator';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { HealthReportSchema, LivenessSchema } from './health.responses';

@ApiTag('HEALTH')
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly db: DatabaseHealthIndicator,
    private readonly neo4j: Neo4jHealthIndicator,
  ) {}

  @Get('live')
  @Public()
  @ApiOperation({
    summary: 'Check that the API is running',
    description: 'Checks if the application process is running. Used by orchestrators to detect hung processes.',
  })
  @ApiData(LivenessSchema, { description: 'Application is alive' })
  liveness() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('ready')
  @Public()
  @HealthCheck({ swaggerDocumentation: false })
  @ApiOperation({
    summary: 'Check that the API can serve requests',
    description: 'Checks if the application is ready to receive traffic. Includes database connectivity check.',
  })
  @ApiData(HealthReportSchema, { description: 'Application is ready' })
  @ApiResponse({
    status: 503,
    description:
      'Application is not ready; `details` names the dependencies, or `shutdown` while a process that was told to stop finishes its answers',
  })
  async readiness(): Promise<HealthCheckResult & { timestamp: string }> {
    // A load balancer sends new requests elsewhere (#1405)
    if (isDraining()) {
      throw new ServiceUnavailableException({ message: 'The server is stopping', details: { shutdown: { status: 'down' } } });
    }
    const result = await this.health.check([
      () => this.db.isHealthy('database'),
      () => this.neo4j.isHealthy('neo4j'),
    ]);

    return {
      ...result,
      timestamp: new Date().toISOString(),
    };
  }

  @Get()
  @Public()
  @HealthCheck({ swaggerDocumentation: false })
  @ApiOperation({
    summary: 'Check the API and its dependencies',
    description: 'Comprehensive health check including all dependencies.',
  })
  @ApiData(HealthReportSchema, { description: 'All checks passed' })
  @ApiResponse({ status: 503, description: 'One or more checks failed; `details` names the dependencies' })
  async fullHealth(): Promise<HealthCheckResult & { timestamp: string }> {
    const result = await this.health.check([
      () => this.db.isHealthy('database'),
      () => this.neo4j.isHealthy('neo4j'),
      // Add more indicators here as needed:
      // () => this.redis.isHealthy('redis'),
      // () => this.external.isHealthy('external-api'),
    ]);

    return {
      ...result,
      timestamp: new Date().toISOString(),
    };
  }
}
