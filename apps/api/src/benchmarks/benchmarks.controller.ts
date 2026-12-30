import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { RateLimiter } from '../oauth/rate-limiter';
import { BenchmarksApiService } from './api/benchmarks-api.service';
import { BenchmarkTrialTraceService } from './api/benchmark-trial-trace.service';
import {
  BenchmarkIdParamDto,
  CompareQueryDto,
  CreateBenchmarkDto,
  DeleteBenchmarkQueryDto,
  EstimateBenchmarkDto,
  ExportQueryDto,
  ListBenchmarksQueryDto,
  ListTrialsQueryDto,
  TrialIdParamDto,
  UpdateBenchmarkDto,
} from './api/dto/benchmarks.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiData, ApiDownload } from '../openapi/response-schema';
import { BenchmarkComparisonSchema, BenchmarkDetailSchema, BenchmarkEstimateSchema, BenchmarkExportSchema, BenchmarkPageSchema, BenchmarkScorecardSchema, BenchmarkTrialDetailSchema, BenchmarkTrialPageSchema, TrialTracesMetaSchema } from './benchmarks.responses';
import { LlmTraceSchema } from '../semantic-models/semantic-models.responses';


/** Exports per user per window, counted over all API processes. */
export const EXPORT_RATE_LIMIT = 20;
export const EXPORT_RATE_WINDOW_MS = 60 * 1000;

const ID_PARAM = { name: 'id', type: String, format: 'uuid', description: 'Benchmark id' } as const;

/**
 * Answer benchmarks (BM.11, #248; docs/specs/BENCHMARKS.md §8, §9, §13).
 * Reading needs `benchmarks:read`; starting, cancelling and deleting need
 * `benchmarks:run` (a benchmark spends LLM budget). No MCP tool reaches any
 * of this (`test/architecture/mcp-no-benchmarks.spec.ts`).
 */
@ApiTag('BENCHMARKS')
@Controller('benchmarks')
export class BenchmarksController {
  /** 20 exports per user per minute. */
  readonly exportLimiter = new RateLimiter('benchmarks.export', EXPORT_RATE_LIMIT, EXPORT_RATE_WINDOW_MS);

  constructor(
    private readonly service: BenchmarksApiService,
    private readonly traceService: BenchmarkTrialTraceService,
  ) {}

  @Post('estimate')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Estimate the trials, spend and time of a benchmark',
    description:
      'Body: the start body (name optional). trials = questions x arms x trialsPerQuestion. Spend: the median (low) and 90th percentile (high) tokens and model calls per trial of the last completed benchmark on the suite (or the pack defaults), priced per arm with the price table and benchmarks.prices; an arm whose model has no price has spendUsd null, never 0: the total is then a lower bound (costKnown false), and null when no arm has a price. An arm by modelId is priced with benchmarks.prices, else the price stated for the model. durationSeconds: trials x median (low) and x p90 (high) duration; trials run one at a time. basis states where the figures came from. generation: null unless an arm has semantics generated; then the generated-semantics estimate (cached: 0; else the cost of the last generation, or usd null and known false), kept out of spendUsd and the budget because the variant is generated before the start (POST /api/benchmarks/suites/:key/generated). No model is called.',
  })
  @ApiData(BenchmarkEstimateSchema, { description: '{ trials, questions, trialsPerQuestion, spendUsd: { low, high } | null, costKnown, durationSeconds: { low, high }, budgetUsd, mayExceedBudget, perArm[] (with semantics), basis: { source: last_benchmark | pack_defaults, benchmarkId, description, profile }, generation: { cached, needsGeneration, usd, known, basis: cached | last_generation | none, lastCost, arms } | null }' })
  @ApiResponse({ status: 400, description: 'Invalid body, unknown question id or category (INVALID_BENCHMARK), MODEL_NOT_FOUND (unknown modelId) or PROVIDER_NOT_CONFIGURED (the provider of a modelId is off)' })
  @ApiResponse({ status: 404, description: 'Unknown suite' })
  async estimate(@Body() body: EstimateBenchmarkDto, @CurrentUser() user: RequestUser) {
    return this.service.estimate(body, user);
  }

  @Get()
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'List benchmarks',
    description:
      'Each item: status, suite, arms, progress (total, done, byVerdict), budget and spend, costKnown, the leading arm (accuracy and Wilson 95% interval as fractions 0..1, [low, high]), headlineWithheld with its reason, ontologyLift, times.',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, example: 20, description: '1 to 100' })
  @ApiData(BenchmarkPageSchema, { description: '{ items, total, page, pageSize, totalPages }' })
  async list(@Query() query: ListBenchmarksQueryDto) {
    return this.service.list(query.page, query.pageSize);
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Start a benchmark',
    description:
      'suite is a built-in suite key or ontology:<ontologyId> (BM.20: the ontology\'s active verified queries are the questions, each held out of its own trial\'s verified examples; needs ontologies:read; schema_only and generated-semantics arms are refused). Body: { name, suite (or suiteKey), arms: [{ modelId, or provider or providerId and model?; mode: ontology | schema_only, semantics?: gold | generated (ontology arms only, default gold), label?, ref?, phases? }], categories?, questionIds?, trialsPerQuestion?, budgetUsd?, trialTimeoutSeconds?, orderSeed?, baselineId? }. modelId is a registered model, also one that is off; the benchmark keeps its steps, output mode, context window and prices and runs on that copy. Omitted values take the benchmarks settings defaults. Creates the benchmark (status queued) and its trials, then runs them one at a time in the background. Audited as benchmark.started.',
  })
  @ApiData(BenchmarkDetailSchema, { status: 201, description: 'The benchmark (same shape as GET /api/benchmarks/:id), status queued' })
  @ApiResponse({
    status: 400,
    description: 'INVALID_BENCHMARK (bad body, unknown question or category, duplicate arm label, too many arms), MODEL_NOT_FOUND (unknown modelId) or PROVIDER_NOT_CONFIGURED (also when the provider of a modelId is off)',
  })
  @ApiResponse({
    status: 403,
    description: 'BENCHMARKS_DISABLED (benchmarks.enabled is false), or missing permission (an ontology suite, ontology:<id>, also needs ontologies:read)',
  })
  @ApiResponse({ status: 404, description: 'Unknown suite' })
  @ApiResponse({
    status: 409,
    description: 'BENCHMARK_RUNNING (one is queued or running), SUITE_NOT_READY, SUITE_VERSION_MISMATCH, ONTOLOGY_OUT_OF_DATE (gold arms), GENERATED_SEMANTICS_NOT_READY (a generated arm and no ready generated variant) or GENERATED_SEMANTICS_STALE (the variant was made with another suite version, data or settings: regenerate it)',
  })
  async start(@Body() body: CreateBenchmarkDto, @CurrentUser() user: RequestUser) {
    return this.service.start(body, user);
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'Get a benchmark',
    description:
      'The list item plus trialsPerQuestion, questionFilter, errorMessage, cancelledAt, trialTimeoutSeconds, orderSeed, commit, semanticsFingerprint, baselineId and the settings snapshot taken at start.',
  })
  @ApiParam(ID_PARAM)
  @ApiData(BenchmarkDetailSchema, { description: 'The benchmark' })
  @ApiResponse({ status: 404, description: 'Benchmark not found' })
  async get(@Param() params: BenchmarkIdParamDto) {
    return this.service.get(params.id);
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @ApiOperation({
    summary: 'Set the baseline of a benchmark',
    description:
      'Body: { baselineId } (a benchmark id, or null to clear). The baseline must exist, be another benchmark, and have the same suite key and version. Audited as benchmark.baseline_set (ids only).',
  })
  @ApiParam(ID_PARAM)
  @ApiData(BenchmarkDetailSchema, { description: 'The benchmark (same shape as GET /api/benchmarks/:id)' })
  @ApiResponse({ status: 400, description: 'Invalid body, or INVALID_BASELINE (unknown, or the benchmark itself)' })
  @ApiResponse({ status: 404, description: 'Benchmark not found' })
  @ApiResponse({ status: 409, description: 'BENCHMARK_SUITE_MISMATCH: the baseline ran another suite or suite version' })
  async update(@Param() params: BenchmarkIdParamDto, @Body() body: UpdateBenchmarkDto, @CurrentUser() user: RequestUser) {
    return this.service.setBaseline(params.id, body.baselineId, user);
  }

  @Get(':id/compare')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'Compare a benchmark with a baseline',
    description:
      'docs/specs/BENCHMARKS.md §10. baseline: the other benchmark id (default: the stored baselineId). Arms matched by ref, then label; unmatched arms listed. Per matched arm, overall and per category: deltas of accuracy, allTrialsPass, reliabilityScore, costPerCorrectUsd, latencyMedianMs, medianLlmCalls, contextPackRecall, each with direction (better, worse, same, not_comparable) and withinNoise (rates: the Wilson 95% intervals overlap; other metrics: relative change under 5%). Flipped questions (fixed, broken) with a trial id on each side. Both sides: commit and semantics state; settingsDifferences lists the settings-snapshot keys that differ (keys only).',
  })
  @ApiParam(ID_PARAM)
  @ApiQuery({ name: 'baseline', required: false, type: String, description: 'Baseline benchmark id (uuid)' })
  @ApiData(BenchmarkComparisonSchema, { description: 'The comparison (format benchmark-compare)' })
  @ApiResponse({ status: 400, description: 'Malformed id, NO_BASELINE (none given or stored) or INVALID_BASELINE (itself)' })
  @ApiResponse({ status: 404, description: 'Benchmark or baseline not found' })
  @ApiResponse({ status: 409, description: 'BENCHMARK_SUITE_MISMATCH: different suite key or version' })
  async compare(@Param() params: BenchmarkIdParamDto, @Query() query: CompareQueryDto) {
    return this.service.compare(params.id, query.baseline);
  }

  @Get(':id/trials')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'List the trials of a benchmark',
    description: 'Filters: status, verdict, arm (arm ref), category, question (question id). No SQL, no result rows.',
  })
  @ApiParam(ID_PARAM)
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: '1 to 200 (default 50)' })
  @ApiQuery({ name: 'status', required: false, enum: ['pending', 'running', 'completed', 'skipped'] })
  @ApiQuery({ name: 'verdict', required: false, enum: ['pass', 'fail', 'error', 'skipped'] })
  @ApiQuery({ name: 'arm', required: false, type: String, description: 'Arm ref' })
  @ApiQuery({ name: 'category', required: false, type: String })
  @ApiQuery({ name: 'question', required: false, type: String, description: 'Question id' })
  @ApiData(BenchmarkTrialPageSchema, { description: '{ items, total, page, pageSize, totalPages }' })
  @ApiResponse({ status: 404, description: 'Benchmark not found' })
  async trials(@Param() params: BenchmarkIdParamDto, @Query() query: ListTrialsQueryDto) {
    return this.service.listTrials(params.id, query);
  }

  @Get(':id/trials/:trialId')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'Get a trial',
    description:
      'Includes finalSql (it can hold warehouse literals), the named checks, resultSummary (row counts and mismatch kind: never a result row), metrics, the question and its reference SQL, the same question across arms and attempts, and grounding ({ datasets: [{ name, needed }], neededKnown, joinPath: [{ from, to, relationship }] | null }, read from the stored message metadata: dataset and relationship names only; null when not recorded or for a schema-only arm). trace ({ chatId, messageId }, the full LLM trace) is returned only when the caller also has data_agent:read; otherwise null.',
  })
  @ApiParam(ID_PARAM)
  @ApiParam({ name: 'trialId', type: String, format: 'uuid' })
  @ApiData(BenchmarkTrialDetailSchema, { description: 'The trial' })
  @ApiResponse({ status: 404, description: 'Benchmark or trial not found' })
  async trial(@Param() params: TrialIdParamDto, @CurrentUser() user: RequestUser) {
    return this.service.getTrial(params.id, params.trialId, user);
  }

  @Get(':id/trials/:trialId/traces')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ, PERMISSIONS.DATA_AGENT_READ] })
  @ApiOperation({
    summary: 'List the LLM traces of a trial',
    description:
      "Same shape as GET /api/data-agent/chats/:chatId/messages/:messageId/traces, for the trial's own chat and message only. 404 when the trial is unknown, has no chat, or its chat is not a chat of this benchmark. Prompts can hold value-index values. Once trace retention (dataAgent.diagnostics.retentionDays) has deleted the traces, the list is empty and meta carries purged: true, purgedAt and retentionDays. Audited as benchmark.trace_viewed (ids only).",
  })
  @ApiParam(ID_PARAM)
  @ApiParam({ name: 'trialId', type: String, format: 'uuid' })
  @ApiData(LlmTraceSchema.array(), { description: 'LLM traces in call order', meta: TrialTracesMetaSchema })
  @ApiResponse({ status: 404, description: 'Trial not found, no chat, or not a chat of this benchmark' })
  async trialTraces(@Param() params: TrialIdParamDto, @CurrentUser() user: RequestUser) {
    return this.traceService.getTrialTraces(params.id, params.trialId, user.id);
  }

  @Get(':id/scorecard')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'Get the scorecard of a benchmark',
    description: 'Computed live while the benchmark runs, cached once it ends. Per arm and per arm x category (docs/specs/BENCHMARKS.md §9). Shares are fractions 0..1; intervals { low, high }.',
  })
  @ApiParam(ID_PARAM)
  @ApiData(BenchmarkScorecardSchema, { description: 'The scorecard (format benchmark-scorecard)' })
  @ApiResponse({ status: 404, description: 'Benchmark not found' })
  async scorecard(@Param() params: BenchmarkIdParamDto) {
    return this.service.scorecard(params.id);
  }

  @Get(':id/export')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'Download the scorecard as JSON or CSV',
    description:
      'json: { format: benchmark-export, version, exportedAt, benchmark, scorecard } (the scorecard exactly as GET /scorecard). csv: one row per arm and one per arm x category, the scorecard figures unchanged. Sent as an attachment, not in the { data } envelope. 20 exports per user per minute. Audited as benchmark.exported.',
  })
  @ApiParam(ID_PARAM)
  @ApiQuery({ name: 'format', required: false, enum: ['json', 'csv'] })
  @ApiDownload({ 'application/json': BenchmarkExportSchema, 'text/csv': null }, { description: 'The file' })
  @ApiResponse({ status: 404, description: 'Benchmark not found' })
  @ApiResponse({ status: 429, description: 'Too many exports (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async export(
    @Param() params: BenchmarkIdParamDto,
    @Query() query: ExportQueryDto,
    @CurrentUser() user: RequestUser,
    @Res() res: FastifyReply,
  ) {
    const limit = await this.exportLimiter.hit(user.id);
    if (!limit.allowed) {
      res.header('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException(
        { code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const file = await this.service.exportBenchmark(params.id, query.format, user);
    return res
      .status(200)
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `attachment; filename="${file.filename}"`)
      .header('Cache-Control', 'no-store')
      .send(file.body);
  }

  @Post(':id/cancel')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a benchmark',
    description: 'Pending and running trials become skipped (cancelled); the scorecard is cached. Idempotent on a cancelled benchmark. Audited as benchmark.cancelled.',
  })
  @ApiParam(ID_PARAM)
  @ApiData(BenchmarkDetailSchema, { description: 'The benchmark, status cancelled' })
  @ApiResponse({ status: 404, description: 'Benchmark not found' })
  @ApiResponse({ status: 409, description: 'BENCHMARK_NOT_LIVE: it already completed or failed' })
  async cancel(@Param() params: BenchmarkIdParamDto, @CurrentUser() user: RequestUser) {
    return this.service.cancel(params.id, user);
  }

  @Delete(':id')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete an ended benchmark',
    description:
      'deleteChats=true also deletes the chats its trials ran in (owned by the benchmark system user); otherwise they stay, unlinked. Audited as benchmark.deleted.',
  })
  @ApiParam(ID_PARAM)
  @ApiQuery({ name: 'deleteChats', required: false, enum: ['true', 'false'] })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 404, description: 'Benchmark not found' })
  @ApiResponse({ status: 409, description: 'BENCHMARK_LIVE: queued or running; cancel it first' })
  async remove(
    @Param() params: BenchmarkIdParamDto,
    @Query() query: DeleteBenchmarkQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<void> {
    await this.service.remove(params.id, query.deleteChats, user);
  }
}
