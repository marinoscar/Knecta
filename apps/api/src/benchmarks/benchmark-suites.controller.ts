import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { SuiteInstallService } from './suites/suite-install.service';
import { SuiteKeyParamDto } from './suites/dto/suite-key.dto';
import { OwnOntologySuiteService } from './own-ontology/own-ontology-suite.service';
import { ListSuitesQueryDto } from './own-ontology/list-suites-query.dto';

/**
 * Benchmark suites (BM.6, #243; docs/specs/BENCHMARKS.md §4.2, §5, §13):
 * list, inspect, install, reload data, restore factory settings, uninstall.
 * Reads need `benchmarks:read`; operations need `benchmarks:run`, and install,
 * reload and restore also `ontologies:write` (they write verified examples
 * and rebuild the value index as the signed-in user).
 */
@ApiTags('Benchmarks')
@Controller('benchmarks/suites')
export class BenchmarkSuitesController {
  constructor(
    private readonly service: SuiteInstallService,
    private readonly ontologySuites: OwnOntologySuiteService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'List benchmark suites: built-in suites and ontology suites (benchmarks:read)',
    description:
      'Built-in suites (kind built_in) with install status and factory or modified state, then, for a caller who also has ontologies:read, one entry per ready ontology (kind ontology, key ontology:<id>): its active verified query count, minVerifiedQueries (5), available (true from 5 up), state (available, too_few_verified_queries, ontology_out_of_date), version (hash of the active queries) and dataAgentEnabled. Never a question or SQL. kind narrows the list.',
  })
  @ApiQuery({ name: 'kind', required: false, enum: ['built_in', 'ontology'] })
  @ApiResponse({ status: 200, description: 'Built-in suites, then ontology suites' })
  async list(@Query() query: ListSuitesQueryDto, @CurrentUser() user: RequestUser) {
    const builtIn = query.kind === 'ontology' ? [] : await this.service.list();
    const canReadOntologies = user.permissions.includes(PERMISSIONS.ONTOLOGIES_READ);
    const own = query.kind === 'built_in' || !canReadOntologies ? [] : await this.ontologySuites.list();
    return [...builtIn, ...own];
  }

  @Get(':key')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'Get a suite: layers, counts, install status, factory or modified (benchmarks:read)',
    description:
      'state is not_installed, installing, reloading, restoring, failed, factory or modified. A failed install carries errorMessage and, when a database privilege is missing, adminSql: the SQL a PostgreSQL administrator runs before Retry. Value index figures are counts only.',
  })
  @ApiParam({ name: 'key', type: String, example: 'knecta-fixture' })
  @ApiResponse({ status: 200, description: 'Suite detail' })
  @ApiResponse({ status: 404, description: 'Unknown suite' })
  async get(@Param() params: SuiteKeyParamDto) {
    return this.service.get(params.key);
  }

  @Get(':key/changes')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'Differences from factory settings (benchmarks:read)',
    description:
      'One entry per differing model property, dataset, field, relationship, metric or verified example: kind, name, change (added, removed, changed), factory value and current value. ontologyOutOfDate is true when the semantic model changed after the last ontology build (reason model_changed) or the build did not record its model (build_not_recorded).',
  })
  @ApiParam({ name: 'key', type: String, example: 'knecta-fixture' })
  @ApiResponse({ status: 200, description: '{ key, state, ontologyOutOfDate, ontologyOutOfDateReason, changes[] }' })
  @ApiResponse({ status: 404, description: 'Unknown or not installed suite' })
  async changes(@Param() params: SuiteKeyParamDto) {
    return this.service.changes(params.key);
  }

  @Get(':key/questions')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({ summary: 'Questions, categories and reference SQL of a suite (benchmarks:read)' })
  @ApiParam({ name: 'key', type: String, example: 'knecta-fixture' })
  @ApiResponse({ status: 200, description: '{ key, version, categories, total, questions[] }' })
  @ApiResponse({ status: 404, description: 'Unknown suite' })
  async questions(@Param() params: SuiteKeyParamDto) {
    return this.service.questions(params.key);
  }

  @Post(':key/install')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Install a suite in the background (benchmarks:run and ontologies:write)',
    description:
      'Creates the suite database, its read-only login and connection, the gold semantic model, the ontology (switched off in the Data Agent), the value index and the verified examples. Poll GET /api/benchmarks/suites/:key. Idempotent: a ready install is left unchanged; a failed one is retried. Audited as benchmark.suite_installed.',
  })
  @ApiParam({ name: 'key', type: String, example: 'knecta-fixture' })
  @ApiResponse({ status: 202, description: '{ key, status, install }' })
  @ApiResponse({ status: 403, description: 'Missing benchmarks:run or ontologies:write' })
  @ApiResponse({ status: 404, description: 'Unknown suite' })
  @ApiResponse({ status: 409, description: 'The suite is busy (SUITE_BUSY)' })
  async install(@Param() params: SuiteKeyParamDto, @CurrentUser() user: RequestUser) {
    return this.service.install(params.key, user);
  }

  @Post(':key/reload-data')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Re-create the suite data from the pack (benchmarks:run and ontologies:write)',
    description: 'Reloads schema and data, records the data fingerprint and rebuilds the value index. Semantics are not touched.',
  })
  @ApiParam({ name: 'key', type: String, example: 'knecta-fixture' })
  @ApiResponse({ status: 202, description: '{ key, status, install }' })
  @ApiResponse({ status: 403, description: 'Missing benchmarks:run or ontologies:write' })
  @ApiResponse({ status: 404, description: 'Unknown or not installed suite' })
  @ApiResponse({ status: 409, description: 'A benchmark on the suite is live (BENCHMARK_RUNNING) or the suite is busy (SUITE_BUSY)' })
  async reloadData(@Param() params: SuiteKeyParamDto, @CurrentUser() user: RequestUser) {
    return this.service.reloadData(params.key, user);
  }

  @Post(':key/restore')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Restore factory settings (benchmarks:run and ontologies:write)',
    description:
      'Replaces the semantic model and verified examples with the pack, reloads the data, rebuilds the ontology (same id; the Available in the Data Agent switch is kept) and the value index. Touches nothing outside the suite. Audited as benchmark.suite_restored.',
  })
  @ApiParam({ name: 'key', type: String, example: 'knecta-fixture' })
  @ApiResponse({ status: 202, description: '{ key, status, install }' })
  @ApiResponse({ status: 403, description: 'Missing benchmarks:run or ontologies:write' })
  @ApiResponse({ status: 404, description: 'Unknown or not installed suite' })
  @ApiResponse({ status: 409, description: 'A benchmark on the suite is queued or running (BENCHMARK_RUNNING), or the suite is busy' })
  async restore(@Param() params: SuiteKeyParamDto, @CurrentUser() user: RequestUser) {
    return this.service.restore(params.key, user);
  }

  @Delete(':key')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @ApiOperation({
    summary: 'Uninstall a suite (benchmarks:run)',
    description:
      'Drops the suite database and its read-only login, deletes the connection, semantic model and ontology (Neo4j graph included). Benchmark results are kept. Audited as benchmark.suite_uninstalled.',
  })
  @ApiParam({ name: 'key', type: String, example: 'knecta-fixture' })
  @ApiResponse({ status: 200, description: '{ key, uninstalled: true }' })
  @ApiResponse({ status: 404, description: 'Unknown or not installed suite' })
  @ApiResponse({ status: 409, description: 'A benchmark on the suite is live, or the suite is busy' })
  async uninstall(@Param() params: SuiteKeyParamDto, @CurrentUser() user: RequestUser) {
    return this.service.uninstall(params.key, user);
  }
}
