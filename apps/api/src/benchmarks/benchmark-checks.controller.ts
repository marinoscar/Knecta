import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { ComponentChecksService } from './checks/component-checks.service';
import { CheckRunIdParamDto, LatestChecksQueryDto, StartChecksDto } from './checks/dto/check-run.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { BenchmarkCheckRunSchema } from './benchmarks.responses';

/**
 * Component checks (BM.7, #244; docs/specs/BENCHMARKS.md §7, §13):
 * context-pack recall, join paths and value index matches of an installed
 * suite, without any chat-model call. Starting needs `benchmarks:run`;
 * reading needs `benchmarks:read`.
 */
@ApiTag('BENCHMARK_CHECKS')
@Controller('benchmarks/checks')
export class BenchmarkChecksController {
  constructor(private readonly service: ComponentChecksService) {}

  @Post()
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Start the component checks of a suite',
    description:
      'Body { suite }. Creates a run (status running) and returns it; poll GET /api/benchmarks/checks/:id. No chat-model call is made; grounding embeds each question. A check that cannot run (suite not installed, ontology not ready, embeddings unavailable, value index off or empty) is inconclusive with a reason, never passed. Results hold ids, table, dataset and field names, counts and timings, never a warehouse value. Audited as benchmark.checks_run when the run ends.',
  })
  @ApiData(BenchmarkCheckRunSchema, { status: 202, description: 'The run: { id, suiteKey, suiteVersion, semanticsFingerprint, status, commit, startedAt, completedAt, progress, results }' })
  @ApiResponse({ status: 404, description: 'Unknown suite' })
  @ApiResponse({ status: 409, description: 'A check run of the suite is already going (CHECKS_RUNNING)' })
  async start(@Body() body: StartChecksDto, @CurrentUser() user: RequestUser) {
    return this.service.start(body.suite, user.id);
  }

  @Get('latest')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({ summary: 'Get the latest component checks of a suite' })
  @ApiQuery({ name: 'suite', type: String, example: 'knecta-fixture' })
  @ApiData(BenchmarkCheckRunSchema, { description: 'The run, with per-check and per-question results once completed' })
  @ApiResponse({ status: 404, description: 'Unknown suite, or no run yet' })
  async latest(@Query() query: LatestChecksQueryDto) {
    return this.service.latest(query.suite);
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({ summary: 'Get one run of component checks' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(BenchmarkCheckRunSchema, { description: 'The run, with per-check and per-question results once completed' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  async get(@Param() params: CheckRunIdParamDto) {
    return this.service.get(params.id);
  }
}
