import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { DataAgentStateType } from '../state';
import { CannotAnswerArtifact, QuerySpec, StepResult, StepResultData, TrackedToolCall } from '../types';
import { EmitFn } from '../graph';
import { neededByStatements, type SourceChangeGuard } from '../utils/source-changes';
import { combineRefusal, metricRefusal, statementRoute, truncatedRefusal, type StatementRoute } from '../utils/source-routing';
import { databaseTypeOfStep, dialectOfStep, sharesConnection } from '../utils/step-engine';
import { checkPart, sidesOf } from '../combine/check-part';
import { runLinkedCombine, type CombinePart } from '../combine/linked-combine';
import { COMBINE_TIMED_OUT } from '../combine/locked-combine';
import type { StepCombine } from '../combine/types';
import { applyUsedJoins } from '../utils/join-check';
import { buildExecutorRepairPrompt, buildPythonGenerationPrompt } from '../prompts/executor.prompt';
import { DiscoveryService } from '../../../discovery/discovery.service';
import { SandboxService } from '../../../sandbox/sandbox.service';
import { extractTokenUsage, mergeTokenUsage } from '../utils/token-tracker';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { extractTextContent } from '../utils/content-extractor';
import { bindWebSearch, offersWebSearch } from '../tools';
import { runValidatedQuery } from '../utils/validated-query';
import { datasetsIn, sqlDialectOf, tableRef } from '../../../common/sql/sql-analysis';
import { fillStepRefs, findStepRefs, StepValueUse } from '../sql/step-values';
import type { SqlErrorContext, SqlErrorLog, SqlFailure } from '../../diagnostics/sql-error-log';
import { dialectOf, ExecutedQueryRecorder } from '../executed-queries/recorder';
import type { ExecutedQuery } from '../executed-queries/types';
import { adaptedMetrics, metricUsage } from '../evidence/build-evidence';
import { Logger } from '@nestjs/common';
import { formatNameSuggestions, suggestRepairNames } from '../utils/name-suggestions';
import { FULL_QUERY_ROW_CAP, STATE_ROW_LIMIT } from '../utils/result-caveats';
import { buildStepResultEvent } from '../utils/step-result-event';
import { columnFormatsOf, formatOfInputColumns } from '../utils/column-formats';
import type { ModelFormats } from '../utils/model-formats';
import type { FormatOfColumn } from '../../../common/sql/output-formats';
import { buildColumnLabelIndex, describeResultColumns, storedRows } from '../utils/result-columns';
import { runEmptyResultProbe, warehouseMs } from '../utils/empty-result-probe';
import { isEmptyResult, ProbeDataset } from '../utils/filter-probe';
import { z } from 'zod';
import {
  buildChartSpec,
  chartMissingCaveat,
  CHART_COLUMNS_CHOSEN_CAVEAT,
  chooseFallbackIntent,
  dropPlaceholderSeries,
  validateChartIntent,
  ChartIntent,
  ChartMissingCause,
} from '../charts/build-chart-spec';
import { datasetSourceLabel, queryDatasetFields } from '../utils/dataset-queries';
import { checkPeriodCoverage, hasNoData, readPeriods, type PeriodReadInput } from '../utils/period-coverage';
import { utcDay } from '../prompts/output-rules.prompt';
import { traceErrorText } from '../../../llm/credential-redaction';

// ─── Chart Specification Validation Schema ───

const ChartSeriesSchema = z.object({
  label: z.string().describe('Series name shown in legend'),
  data: z.array(z.number()).describe('Numeric values, one per category'),
});

const ChartSliceSchema = z.object({
  label: z.string().describe('Slice label'),
  value: z.number().describe('Slice value (converted to percentage)'),
});

const ChartPointSchema = z.object({
  x: z.number().describe('X coordinate'),
  y: z.number().describe('Y coordinate'),
  label: z.string().nullable().optional().describe('Optional point label for hover tooltip'),
});

export const ChartSpecSchema = z.object({
  type: z.enum(['bar', 'line', 'pie', 'scatter'])
    .describe('Chart type (determines MUI X component)'),
  title: z.string()
    .min(1)
    .max(60)
    .describe('Concise chart title (max 60 chars)'),
  xAxisLabel: z.string().nullable().optional()
    .describe('X-axis label with units (e.g., "Month", "Region")'),
  yAxisLabel: z.string().nullable().optional()
    .describe('Y-axis label with units (e.g., "Revenue ($M)")'),
  categories: z.array(z.string()).nullable().optional()
    .describe('X-axis category labels (for bar/line charts)'),
  series: z.array(ChartSeriesSchema).nullable().optional()
    .describe('Data series for bar/line charts (can be multiple)'),
  slices: z.array(ChartSliceSchema).max(8).nullable().optional()
    .describe('Pie chart slices (max 8, group remaining as "Other")'),
  points: z.array(ChartPointSchema).nullable().optional()
    .describe('Scatter plot points (x/y coordinates)'),
  layout: z.enum(['vertical', 'horizontal']).nullable().optional()
    .describe('Chart orientation (bar charts only, default: vertical)'),
});

const logger = new Logger('DataAgentExecutor');

/**
 * The repair message of the metric conformance guard (DA4.4): the metrics the
 * query names but computes differently, with their definitions.
 */
export function metricConformanceRepairMessage(metrics: Array<{ name: string; expression: string }>): string {
  return (
    'The query runs, but it does not apply these governed metrics as the ontology defines them. ' +
    'Rewrite the query so that each metric is computed exactly as its definition below, and change nothing else:\n' +
    metrics.map((m) => `- ${m.name} = ${m.expression}`).join('\n')
  );
}

/** Removes markdown code fences the model may wrap around SQL */
export function stripSqlFences(text: string): string {
  return text
    .trim()
    .replace(/^```(?:sql)?\s*\n?/i, '')
    .replace(/\n?```\s*$/, '')
    .trim();
}

const TRAILING_LIMIT = /\s+LIMIT\s+\d+(\s+OFFSET\s+\d+)?\s*;?\s*$/i;

/**
 * A repair must not shrink the result set. If the repaired SQL ends with a LIMIT
 * that the original full SQL did not have, the LIMIT is removed.
 */
export function stripAddedLimit(originalSql: string, repairedSql: string): string {
  if (!repairedSql) return repairedSql;
  if (TRAILING_LIMIT.test(originalSql)) return repairedSql;
  return repairedSql.replace(TRAILING_LIMIT, '').trim();
}

/** Limits of the earlier results given to a repair call (#558). */
const REPAIR_CONTEXT_ROWS = 50;
const REPAIR_CONTEXT_CHARS = 6000;

/** The results of earlier steps for a repair call: the first rows of each, bounded. */
export function buildEarlierResults(results: StepResult[]): string {
  return results
    .filter((r) => r.sqlResult || r.pythonResult)
    .map((r) => {
      const lines = [`Step ${r.stepId} (${r.description}):`];
      if (r.sqlResult) {
        // `data` is the header, the separator, then one line per row
        lines.push(...r.sqlResult.data.split('\n').slice(0, REPAIR_CONTEXT_ROWS + 2));
        if (r.sqlResult.rowCount > REPAIR_CONTEXT_ROWS) lines.push(`(first ${REPAIR_CONTEXT_ROWS} of ${r.sqlResult.rowCount} rows)`);
      }
      if (r.pythonResult) lines.push(r.pythonResult.stdout);
      const text = lines.join('\n');
      return text.length > REPAIR_CONTEXT_CHARS ? `${text.slice(0, REPAIR_CONTEXT_CHARS)}\n(cut)` : text;
    })
    .join('\n\n');
}

/**
 * Empty-result probe settings (DA3.2): `dataAgent.guards.emptyResultProbe`
 * plus the value index deny patterns. Absent or disabled: no probe.
 * `periodCoverage` (#855): `dataAgent.guards.periodCoverage.enabled`.
 */
export interface ExecutorEmptyResultProbeConfig {
  enabled: boolean;
  maxFilters: number;
  denyPatterns: string[];
  periodCoverage?: boolean;
}

/**
 * The combine of results of several connections (#649). `inputRowCap`: rows a
 * result may have (`dataAgent.research.intermediateRowCap`); a longer one is
 * refused, never cut. `llm` writes the statement. `suggestResearch`: a refusal
 * may point to Deep research (Standard mode).
 */
export interface ExecutorCombineConfig {
  inputRowCap: number;
  llm: any;
  suggestResearch: boolean;
}

export function createExecutorNode(
  llm: any,
  structuredLlm: any,
  discoveryService: DiscoveryService,
  sandboxService: SandboxService,
  connectionId: string,
  databaseName: string,
  emit: EmitFn,
  tracer: DataAgentTracer,
  webSearchTool: Record<string, unknown> | null = null,
  repairLlm: any = llm, // DA2.9: the `repair` phase's model
  emptyResultProbe: ExecutorEmptyResultProbeConfig | null = null, // DA3.2
  metricConformanceRepair: boolean = false, // DA4.4: dataAgent.guards.metricConformance.enabled && .repair
  rowCap: number = FULL_QUERY_ROW_CAP, // DA4.11: a research sub-run raises it to research.intermediateRowCap for a result others depend on
  sharedQueryIds: { next: number } | null = null, // DA4.15: a research run shares one id counter across its sub-runs
  sqlErrors: SqlErrorLog | null = null, // DIAG2.2: categories of the errors nothing else keeps; never changes the run
  sourceChanges: SourceChangeGuard | null = null, // OD.17: stops a failed query that needs a broken element; null when the guard is off
  combineConfig: ExecutorCombineConfig | null = null, // #649; null while the model has one connection
  modelFormats: ModelFormats | null = null, // NF.4: the formats the semantic model states
) {
  // Bind web search (server-side) once at node creation time so all invocations
  // within this node share the same bound LLM instance.
  const invoker = bindWebSearch(llm, webSearchTool);
  const repairInvoker = repairLlm === llm ? invoker : bindWebSearch(repairLlm, webSearchTool);
  // DA4.20: one id counter per answer, so a revision's statements get new ids
  const queryIds = sharedQueryIds ?? { next: 1 };

  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    emit({ type: 'phase_start', phase: 'executor', description: 'Executing queries and analysis' });

    const stepResults: StepResult[] = [];
    const trackedToolCalls: TrackedToolCall[] = [];
    const plan = state.plan!;
    let nodeTokens = { prompt: 0, completion: 0, total: 0 };
    // Structured (capped) query results per step, used to build charts in code
    // (DA2.8: also returned as `resultData` for the code checks and the Explainer)
    const structuredResults = new Map<number, StepResultData>();
    // OD.17: set when a failed query needs an element the Ontology Doctor reports as broken
    const sourceChanged: { refusal: CannotAnswerArtifact | null } = { refusal: null };
    const notRouted: { refusal: CannotAnswerArtifact | null } = { refusal: null };
    // #649: with several connections, each step's statements run on its own and are refused when they read another
    const placeOf = (stepId: number): { databaseType: string; route?: StatementRoute; dialect?: string } => {
      if (!state.sources) return { databaseType: state.databaseType };
      const sourceKey = groundedById.get(stepId)?.sourceKey ?? null;
      const databaseType = databaseTypeOfStep(state, stepId);
      return { databaseType, dialect: dialectOf(databaseType), route: statementRoute(state.sources, sourceKey, state.contextPack?.metrics) };
    };
    const sourceOf = (stepId: number): { sourceKey?: string } => {
      const sourceKey = state.sources ? groundedById.get(stepId)?.sourceKey : undefined;
      return sourceKey ? { sourceKey } : {};
    };
    const groundedById = new Map((state.joinPlan?.steps ?? []).map((g) => [g.stepId, g]));
    const resultDataOf = (): Record<number, StepResultData> => Object.fromEntries(structuredResults);
    // Business labels of result columns (DA4.21): field labels of the pack's dataset YAML
    let columnLabels: Map<string, string> | null = null;
    const labelsOf = () =>
      (columnLabels ??= buildColumnLabelIndex(state.contextPack?.datasets ?? state.joinPlan?.relevantDatasets ?? []));
    // #558: the queries with the values of earlier steps filled in; what ran is what the later phases read
    const filledSpecs = new Map<number, QuerySpec>();
    // #649: the statements of combine steps, written here
    const combineSpecs: QuerySpec[] = [];
    const filledQuerySpecs = (): Partial<DataAgentStateType> => {
      if (filledSpecs.size === 0 && combineSpecs.length === 0) return {};
      const querySpecs = [...(state.querySpecs ?? []).map((q) => filledSpecs.get(q.stepId) ?? q), ...combineSpecs];
      return { querySpecs, ...(combineSpecs.length > 0 && state.joinPlan ? { joinPlan: applyUsedJoins(state.joinPlan, querySpecs, combineSpecs.map((q) => ({ stepId: q.stepId, violations: [], source: 'parsed_sql' }))) } : {}) };
    };
    /** The results of earlier steps that a statement of this one may hold: with several connections, those of its own. */
    const valuesFor = (stepId: number): Map<number, StepResultData> =>
      state.sources ? new Map([...structuredResults].filter(([id]) => sharesConnection(state, stepId, id))) : structuredResults;
    // DA4.20: every statement this attempt sends to the warehouse, in run order (never logged)
    const recorder = new ExecutedQueryRecorder(dialectOf(state.databaseType), queryIds);

    // Build schema reference string from joinPlan YAML for repair/python prompts
    const joinPlan = state.joinPlan;
    const datasetSchemas = joinPlan?.relevantDatasets
      .map((ds) => `### ${ds.name} (${datasetSourceLabel(ds, state.databaseType)})\n\`\`\`yaml\n${ds.yaml}\n\`\`\``)
      .join('\n\n') || '';

    // DIAG2.2: classified and stored without the text
    const recordFailures = (kind: SqlErrorContext['kind'], stepId: number, queryId: string | null, failures: SqlFailure[]) =>
      sqlErrors?.record(
        {
          kind,
          engine: placeOf(stepId).databaseType,
          stepId,
          queryId,
          datasets: state.contextPack?.datasets ?? state.joinPlan?.relevantDatasets ?? [],
        },
        failures,
      );

    /** The result of a step, in the state and in the message. Returns the number formats of its columns (NF.1). */
    const storeResult = (
      stepResult: StepResult,
      data: { columns: string[]; rows: any[][]; rowCount: number; truncated?: boolean },
      cap: number,
      /** The statement that ran, for the formats. */
      ran: { sql: string; databaseType: string; formatOfColumn?: FormatOfColumn },
    ) => {
      // Format as pipe-separated table (truncate to 100 rows for state)
      const header = data.columns.join(' | ');
      const separator = data.columns.map(() => '---').join(' | ');
      const rows = data.rows
        .slice(0, STATE_ROW_LIMIT)
        .map((row: any[]) => row.map((v) => (v === null ? 'NULL' : String(v))).join(' | '))
        .join('\n');

      stepResult.executedAt = new Date().toISOString();
      stepResult.sqlResult = {
        rowCount: data.rowCount,
        columns: data.columns,
        data: `${header}\n${separator}\n${rows}`,
        rowCap: cap,
        // Reported by the driver: it reads maxRows + 1 rows at the warehouse
        truncated: data.truncated,
        // The rows the answer card's table shows (DA4.21); same cap as `data`
        rows: storedRows(data.rows, STATE_ROW_LIMIT),
      };
      const formats = columnFormatsOf({
        columns: data.columns,
        rows: data.rows,
        ...ran,
        ...(modelFormats ? { formatOfMetric: modelFormats.formatOfMetric } : {}),
        onError: (errorKind) => logger.warn(`column_formats_failed step=${stepResult.stepId} errorKind=${errorKind}`),
      });
      stepResult.columns = describeResultColumns(data.columns, data.rows, labelsOf(), formats);
      structuredResults.set(stepResult.stepId, {
        columns: data.columns,
        rows: data.rows,
        rowCount: data.rowCount,
        truncated: Boolean(data.truncated),
      });
      return formats;
    };

    // One extra query, no repair: a failure only makes the fan-out check not applicable.
    const runReconcileQuery = async (
      sql: string,
      stepId: number,
      origin: 'model' | 'repaired',
      filledLiterals: ReadonlySet<string>,
    ): Promise<NonNullable<StepResult['reconcile']>> => {
      const failures: SqlFailure[] = [];
      let reconcileQueryId: string | null = null;
      const { route, dialect } = placeOf(stepId);
      const outcome = await runValidatedQuery({
        discoveryService,
        connectionId,
        databaseName,
        ...(route ? { route } : {}),
        sql,
        maxRows: 2,
        filledLiterals,
        repair: async () => null,
        onExecuted: recorder.hook({ kind: 'reconcile', origin, repairedOrigin: false, stepId, ...(dialect ? { dialect } : {}), ...sourceOf(stepId) }, (q) => {
          reconcileQueryId = q.id;
        }),
        onFailure: (f) => failures.push(f),
      });
      recordFailures('reconcile', stepId, reconcileQueryId, failures);
      if (!outcome.ok) return { sql, columns: [], row: null, error: outcome.error };
      // Stored in message metadata: plain JSON values only
      const first = (outcome.result.rows[0] as unknown[] | undefined) ?? null;
      const row = first
        ? first.map((v) =>
            typeof v === 'bigint' ? (Number.isSafeInteger(Number(v)) ? Number(v) : v.toString()) : v instanceof Date ? v.toISOString() : v,
          )
        : null;
      return { sql, columns: outcome.result.columns, row };
    };

    // ── Several connections (#649) ──
    const combineOf = (stepId: number) => plan.steps.find((s) => s.id === stepId)?.combine;
    const keysOf = (combine: StepCombine | undefined) => [...new Set((combine?.inputs ?? []).map((i) => i.sourceKey))];
    const truncatedPart = (combineId: number, partId: number, cap: number) => {
      const combine = combineOf(combineId);
      const input = combine?.inputs.find((i) => i.stepId === partId);
      const connection = state.sources?.label(input?.sourceKey) ?? input?.sourceKey ?? '';
      return truncatedRefusal(connection, input?.datasets ?? [], cap, keysOf(combine), combineConfig?.suggestResearch ?? false);
    };

    /** Joins the results of the connections in DuckDB (`runLinkedCombine`). Sets the result, or its error, on `stepResult`. */
    const runCombineStep = async (step: (typeof plan.steps)[number], combine: StepCombine, stepResult: StepResult): Promise<void> => {
      const fail = (error: string) => {
        stepResult.error = error;
        emit({ type: 'tool_error', phase: 'executor', stepId: step.id, name: 'combine_findings', error });
      };
      const tables = (joinPlan?.relevantDatasets ?? []).map(tableRef);
      const parts: CombinePart[] = [];
      for (const input of combine.inputs) {
        const result = stepResults.find((r) => r.stepId === input.stepId);
        const data = structuredResults.get(input.stepId);
        if (!result || !data) return fail(`The results were not joined: step ${input.stepId} (${input.datasets.join(', ')}) returned no result.`);
        const ran = recorder.list().find((q) => q.id === result.queryId)?.sql ?? '';
        // The text that ran, after any repair, not the one the SQL Builder was checked for
        const check = checkPart(ran, dialectOfStep(state, input.stepId), sidesOf(combine.links, input.stepId), datasetsIn(tables, input.sourceKey));
        if (check.problems.length > 0) return fail(`The results were not joined: in step ${input.stepId}, ${check.problems.join('; ')}.`);
        parts.push({ stepId: input.stepId, description: result.description, data, kinds: check.kinds, filtered: check.filtered });
      }

      const crossing = (state.contextPack?.metrics ?? []).filter((m) => m.crossSource);
      let refusedMetric: string[] = [];
      const outcome = await runLinkedCombine(
        {
          combine,
          parts,
          question:
            `Question: ${state.userQuestion}\n\nStep: ${step.description}\nExpected result: ${step.expectedOutput}` +
            (step.chartType ? `\nA ${step.chartType} chart is drawn from it.` : '') +
            (state.revisionCount > 0 && state.verificationReport?.diagnosis ? `\n\nThe previous result was rejected: ${state.verificationReport.diagnosis}` : ''),
          queryId: `step-${step.id}`,
          rowCap,
          check: (sql) => {
            refusedMetric = crossing.length > 0 ? metricUsage([sql], crossing).map((m) => m.name) : [];
            return refusedMetric.length > 0 ? `the metric ${refusedMetric.join(', ')} reads several connections and may not be computed here; leave it out` : null;
          },
        },
        {
          call: async (kind, messages) => {
            const model = kind === 'write' ? (combineConfig?.llm ?? llm) : repairLlm;
            const { response } = await tracer.trace<any>(
              { phase: 'executor', stepId: step.id, purpose: kind === 'write' ? `combine_step_${step.id}` : `sql_repair_combine_step_${step.id}`, structuredOutput: false },
              messages,
              (options) => model.invoke(messages, options),
            );
            nodeTokens = mergeTokenUsage(nodeTokens, extractTokenUsage(response));
            return extractTextContent(response.content);
          },
          emit: (event) => emit({ ...event, stepId: step.id }),
          phase: 'executor',
          sqlErrors,
        },
      );

      const query = outcome.query;
      const ran = query
        ? recorder.record(
            { kind: 'combine', origin: query.origin, repairedOrigin: false, stepId: step.id, engine: 'duckdb', runnableOnSource: false },
            { ok: query.error === undefined, sql: query.sql, repaired: false, rowCount: query.rowCount, truncated: query.truncated, durationMs: query.durationMs, executedAt: query.executedAt, ...(query.error !== undefined ? { error: query.error } : {}) },
          )
        : null;
      if (ran) stepResult.queryId = ran.id;
      if (outcome.links) {
        stepResult.combine = { inputs: combine.inputs.map((i) => ({ ...i, rowCount: structuredResults.get(i.stepId)!.rowCount })), links: outcome.links };
      }
      if (!outcome.data || !query) {
        fail(`The results of the connections were not joined: ${outcome.cannotCombine ?? outcome.error ?? 'nothing ran'}.`);
        notRouted.refusal = refusedMetric.length > 0 ? metricRefusal(refusedMetric) : combineRefusal(keysOf(combine), outcome.error === COMBINE_TIMED_OUT);
        return;
      }
      if (query.origin === 'repaired') stepResult.repaired = true;
      const formats = storeResult(stepResult, { ...outcome.data, rows: outcome.data.rows as any[][] }, rowCap, {
        sql: query.sql,
        databaseType: 'duckdb',
        formatOfColumn: formatOfInputColumns(combine.inputs.map((i) => stepResults.find((r) => r.stepId === i.stepId)?.columns)),
      });
      combineSpecs.push({
        stepId: step.id,
        description: step.description,
        fullSql: query.sql,
        expectedColumns: outcome.data.columns,
        notes: '',
        relationshipsUsed: [...new Set(combine.links.map((l) => l.relationship))],
        datasetsUsed: [...new Set(combine.inputs.flatMap((i) => i.datasets))],
        measureDatasets: [],
        groupByColumns: [],
        engine: 'duckdb',
      });
      if (ran) emit({ type: 'tool_end', phase: 'executor', stepId: step.id, name: 'query_database', result: `${outcome.data.rowCount} rows returned`, queryId: ran.id, executedQuery: ran });
      emit(buildStepResultEvent(step.id, outcome.data, formats));
      trackedToolCalls.push({ phase: 'executor', stepId: step.id, name: 'combine_findings', args: { sql: query.sql }, result: `${outcome.data.rowCount} rows` });
    };

    try {
      for (const step of plan.steps) {
        emit({ type: 'step_start', stepId: step.id, description: step.description, strategy: step.strategy });

        const stepResult: StepResult = {
          stepId: step.id,
          description: step.description,
          strategy: step.strategy,
          ...sourceOf(step.id),
          ...(step.partOf !== undefined ? { partOf: step.partOf } : {}),
        };
        // #649: a result to combine must be complete, so it may be longer than one to show
        const stepCap = step.partOf !== undefined ? (combineConfig?.inputRowCap ?? rowCap) : rowCap;

        // Build context from dependent steps
        const priorContext = step.dependsOn
          .map((depId) => stepResults.find((r) => r.stepId === depId))
          .filter(Boolean)
          .map((r) => {
            let ctx = `Step ${r!.stepId} (${r!.description}):`;
            if (r!.sqlResult) ctx += `\n${r!.sqlResult.data}`;
            if (r!.pythonResult) ctx += `\n${r!.pythonResult.stdout}`;
            return ctx;
          })
          .join('\n\n');

        // ── SQL Execution ──
        if (step.combine) {
          await runCombineStep(step, step.combine, stepResult);
        } else if (step.strategy === 'sql' || step.strategy === 'sql_then_python') {
          let querySpec = state.querySpecs?.find((q) => q.stepId === step.id);
          // ── Values of earlier steps (#558): filled in before anything is sent; no guess when they cannot be ──
          const place = placeOf(step.id);
          const dialect = sqlDialectOf(place.databaseType);
          const at = { ...(place.dialect ? { dialect: place.dialect } : {}), ...sourceOf(step.id) };
          const routed = place.route ? { route: place.route } : {};
          const filledLiterals = new Set<string>();
          const dependencyIds = new Set<number>(step.dependsOn);
          let fillError: string | null = null;
          let reconcileFillError: string | null = null;
          const recordFill = (used: StepValueUse[], literals: string[]) => {
            for (const l of literals) filledLiterals.add(l);
            const known = stepResult.stepValues ?? [];
            const added = used.filter((u) => !known.some((k) => k.stepId === u.stepId && k.column === u.column));
            if (added.length > 0) stepResult.stepValues = [...known, ...added];
          };
          if (querySpec) {
            const spec: QuerySpec = { ...querySpec };
            const refs = findStepRefs(spec.fullSql, dialect);
            const reconcileRefs = findStepRefs(spec.reconcileSql, dialect);
            for (const r of refs) dependencyIds.add(r.stepId);
            if (refs.length > 0) {
              const filled = fillStepRefs(spec.fullSql, valuesFor(step.id), dialect);
              if (filled.ok) {
                spec.fullSql = filled.sql;
                recordFill(filled.used, filled.literals);
              } else {
                fillError = filled.error;
              }
            }
            if (reconcileRefs.length > 0 && !fillError) {
              // A reconcile query that cannot be filled is never sent; the reason is recorded where it would have run
              const filled = fillStepRefs(spec.reconcileSql!, valuesFor(step.id), dialect);
              if (filled.ok) {
                spec.reconcileSql = filled.sql;
                recordFill(filled.used, filled.literals);
              } else {
                reconcileFillError = filled.error;
              }
            }
            if (!fillError && (refs.length > 0 || reconcileRefs.length > 0)) {
              querySpec = spec;
              filledSpecs.set(step.id, spec);
            }
          }
          if (!querySpec || fillError) {
            stepResult.error = fillError ?? 'No SQL query was generated for this step (SQL Builder may have failed)';
            emit({ type: 'tool_error', phase: 'executor', stepId: step.id, name: 'query_database', error: stepResult.error });
          } else {
            const spec: QuerySpec = querySpec;
            // Validate then full (DA2.11): dry run, one repair on failure (DA2.2 rules), then execute once.
            emit({ type: 'tool_start', phase: 'executor', stepId: step.id, name: 'query_database', args: { sql: spec.fullSql } });
            // Metric conformance repair (DA4.4): a pack metric named but not applied as defined is sent back once
            let conformanceMetrics: string[] = [];
            const packMetrics = state.contextPack?.metrics ?? [];
            const conformance =
              metricConformanceRepair && packMetrics.length > 0
                ? (sql: string): string | null => {
                    const adapted = adaptedMetrics(sql, packMetrics);
                    if (adapted.length === 0) return null;
                    conformanceMetrics = adapted.map((m) => m.name);
                    return metricConformanceRepairMessage(adapted);
                  }
                : undefined;
            let answerQuery: ExecutedQuery | null = null;
            const failures: SqlFailure[] = [];
            const outcome = await runValidatedQuery({
              discoveryService,
              connectionId,
              databaseName,
              ...routed,
              sql: spec.fullSql,
              maxRows: stepCap,
              // Simple tier (DA2.13): the validate phase already dry-ran this SQL
              skipDryRun: spec.dryRunPassed === true,
              filledLiterals,
              ...(conformance ? { conformance } : {}),
              ...(sourceChanges
                ? {
                    refuse: async (sql: string, error: string | null, optional?: boolean) => {
                      const need = { ...neededByStatements(state, [{ ...spec, sql, reconcileSql: null }]), error };
                      const refusal = await sourceChanges.check(need, { record: !optional });
                      if (!optional) sourceChanged.refusal = refusal;
                      return refusal !== null;
                    },
                  }
                : {}),
              onValidationError: (errMsg) =>
                emit({ type: 'tool_error', phase: 'executor', stepId: step.id, name: 'query_database', error: errMsg }),
              // DA4.20: the text that ran, `repaired` after a dry-run or conformance repair
              onExecuted: recorder.hook({ kind: 'answer', origin: 'model', stepId: step.id, ...at }, (q) => {
                answerQuery = q;
              }),
              onFailure: (f) => failures.push(f),
              repair: async (failedSql, errMsg) => {
                const dialectType = (place.databaseType === 's3' || place.databaseType === 'azure_blob') ? 'DuckDB' : place.databaseType;
                // DA3.5: closest real names for an unknown table or column, from the context pack in state only
                const named = suggestRepairNames({
                  error: errMsg,
                  databaseType: place.databaseType,
                  datasets: state.contextPack?.datasets ?? joinPlan?.relevantDatasets ?? [],
                  datasetsUsed: spec.datasetsUsed ?? groundedById.get(step.id)?.datasets ?? [],
                });
                if (named) stepResult.repairSuggestions = named.suggestions;
                const repairPrompt = buildExecutorRepairPrompt(
                  step.description,
                  failedSql,
                  errMsg,
                  dialectType,
                  datasetSchemas,
                  named ? formatNameSuggestions(named) : undefined,
                  // #558: the model wrote this query before the earlier steps ran
                  buildEarlierResults(stepResults.filter((r) => dependencyIds.has(r.stepId) && sharesConnection(state, step.id, r.stepId))) || undefined,
                );
                const repairMessages = [
                  new SystemMessage('You are a SQL repair expert. Fix the broken SQL query and return ONLY the corrected SQL.'),
                  new HumanMessage(repairPrompt),
                ];
                const { response: repairResponse } = await tracer.trace<any>(
                  { phase: 'executor', stepId: step.id, purpose: `sql_repair_step_${step.id}`, structuredOutput: false },
                  repairMessages,
                  (options) => repairInvoker.invoke(repairMessages, options),
                );
                nodeTokens = mergeTokenUsage(nodeTokens, extractTokenUsage(repairResponse));
                let repairedSql = stripAddedLimit(
                  failedSql,
                  stripSqlFences(extractTextContent(repairResponse.content)),
                );
                if (!repairedSql) return null;
                if (findStepRefs(repairedSql, dialect).length > 0) {
                  const filled = fillStepRefs(repairedSql, valuesFor(step.id), dialect);
                  // Not filled: the placeholder check of the dry run stops it
                  if (filled.ok) {
                    repairedSql = filled.sql;
                    recordFill(filled.used, filled.literals);
                  }
                }
                emit({ type: 'tool_start', phase: 'executor', stepId: step.id, name: 'query_database', args: { sql: repairedSql } });
                return repairedSql;
              },
            });

            recordFailures('answer', step.id, (answerQuery as ExecutedQuery | null)?.id ?? null, failures);
            const conformanceRepair = outcome.ok ? outcome.conformanceRepair : undefined;
            if (conformanceRepair) {
              // Names and counts only: never the SQL or the definition
              stepResult.metricRepair = { metrics: conformanceMetrics, outcome: conformanceRepair };
              logger.log(`metric_conformance_repair step=${step.id} metrics=${conformanceMetrics.join(',')} outcome=${conformanceRepair}`);
            }
            if (outcome.repaired) {
              // A conformance repair is not a failed query: it has its own caveat (metricRepair)
              if (conformanceRepair !== 'repaired') stepResult.repaired = true;
              stepResult.originalSql = spec.fullSql;
              stepResult.repairedSql = outcome.sql;
            }

            if (outcome.ok) {
              let data = outcome.result;
              let ranSql = outcome.sql;
              let ranMetrics: typeof outcome.metrics & { probeMs?: number } = outcome.metrics;
              let reconcileSql = spec.reconcileSql;

              // ── Period coverage (#855): the dates the query asks for, before the probe reads a range that is not known ──
              const periodInput = (sql: string): PeriodReadInput => ({
                sql,
                databaseType: place.databaseType,
                datasets: probeDatasetsFor(state, spec.datasetsUsed, groundedById.get(step.id)),
                timeRanges: state.contextPack?.timeRanges,
                today: state.today || utcDay(),
                todayZone: state.todayZone,
              });
              const coverageOn = emptyResultProbe?.periodCoverage === true;
              const unknownPeriods = coverageOn
                ? readPeriods(periodInput(outcome.sql)).periods.filter(
                    (p) => !state.contextPack?.timeRanges?.some((r) => r.dataset === p.dataset && r.field === p.field),
                  )
                : [];
              let readRanges: PeriodReadInput['timeRanges'] = [];

              // ── Empty-result probe (DA3.2): is a filter literal wrong, or is the slice really empty? ──
              if (
                emptyResultProbe?.enabled &&
                !data.truncated &&
                /\b(WHERE|HAVING)\b/i.test(outcome.sql) &&
                isEmptyResult(outcome.sql, data.rows, spec.groupByColumns ?? [])
              ) {
                emit({ type: 'tool_start', phase: 'executor', stepId: step.id, name: 'empty_result_probe', args: {} });
                let probeRepairQuery: ExecutedQuery | null = null;
                const probe = await runEmptyResultProbe({
                  discoveryService,
                  connectionId,
                  databaseName,
                  ...routed,
                  databaseType: place.databaseType,
                  sql: outcome.sql,
                  filledLiterals,
                  maxFilters: emptyResultProbe.maxFilters,
                  denyPatterns: emptyResultProbe.denyPatterns,
                  datasets: probeDatasetsFor(state, spec.datasetsUsed, groundedById.get(step.id)),
                  fieldValues: state.contextPack?.fieldValues,
                  valueMatches: state.contextPack?.valueMatches,
                  groupByColumns: spec.groupByColumns ?? [],
                  maxRows: stepCap,
                  today: state.today || utcDay(),
                  periods: unknownPeriods,
                  // DA4.20: probe and evidence queries are code-built; the literal repair is the model's, repaired
                  onExecuted: (role, record) => {
                    const q = recorder.record(
                      { kind: 'probe', origin: role === 'repair' ? 'repaired' : 'code', repairedOrigin: false, stepId: step.id, ...at },
                      record,
                    );
                    if (role === 'repair') probeRepairQuery = q;
                  },
                  repair: async (prompt) => {
                    const messages = [
                      new SystemMessage('You are a SQL repair expert. Change only the literal values you are told to change and return ONLY the SQL.'),
                      new HumanMessage(prompt),
                    ];
                    const { response } = await tracer.trace<any>(
                      { phase: 'executor', stepId: step.id, purpose: 'empty_result_repair', structuredOutput: false },
                      messages,
                      (options) => repairInvoker.invoke(messages, options),
                    );
                    nodeTokens = mergeTokenUsage(nodeTokens, extractTokenUsage(response));
                    return stripSqlFences(extractTextContent(response.content)) || null;
                  },
                });
                if (probe) {
                  stepResult.emptyResultProbe = probe.info;
                  readRanges = probe.timeRanges;
                  if (probe.repaired) {
                    // The original query's warehouse time becomes probe time; the repaired query is the step's
                    probe.info.probeMs += warehouseMs(outcome.metrics);
                    data = probe.repaired.result;
                    ranSql = probe.repaired.sql;
                    ranMetrics = probe.repaired.metrics;
                    // The repaired statement answers the step; the empty one becomes a supporting probe
                    const kept = probeRepairQuery as ExecutedQuery | null;
                    if (kept) {
                      recorder.relabel(kept.id, 'answer');
                      const original = answerQuery as ExecutedQuery | null;
                      if (original) recorder.relabel(original.id, 'probe');
                      answerQuery = kept;
                    }
                    if (reconcileSql && !reconcileFillError) reconcileSql = applyLiteralChanges(reconcileSql, probe.info.changes ?? []);
                  }
                  ranMetrics = { ...ranMetrics, probeMs: probe.info.probeMs };
                  // Counts and column names only: no literal or stored value in the event
                  const summary = `${probe.info.outcome}: ${probe.info.filters} filter(s) probed, ${probe.info.unmatched.length} matched no rows`;
                  emit({ type: 'tool_end', phase: 'executor', stepId: step.id, name: 'empty_result_probe', result: summary });
                  trackedToolCalls.push({
                    phase: 'executor',
                    stepId: step.id,
                    name: 'empty_result_probe',
                    args: { filters: probe.info.filters, unmatched: probe.info.unmatched },
                    result: summary,
                  });
                  if (probe.repaired) {
                    emit({ type: 'tool_start', phase: 'executor', stepId: step.id, name: 'query_database', args: { sql: ranSql } });
                  }
                } else {
                  emit({ type: 'tool_end', phase: 'executor', stepId: step.id, name: 'empty_result_probe', result: 'not applicable' });
                }
              }

              if (coverageOn) {
                // Reads the statement that ran and its result; changes neither (#855)
                const input = periodInput(ranSql);
                const coverage = checkPeriodCoverage({
                  ...input,
                  timeRanges: [...(readRanges ?? []), ...(input.timeRanges ?? [])],
                  noData: hasNoData(ranSql, data.columns, data.rows, spec.groupByColumns ?? []),
                });
                if (coverage) stepResult.periodCoverage = coverage;
              }

              const formats = storeResult(stepResult, data, stepCap, {
                sql: ranSql,
                databaseType: place.databaseType,
                ...(modelFormats ? { formatOfColumn: modelFormats.formatOfColumn(sourceOf(step.id).sourceKey) } : {}),
              });

              if (data.truncated && step.partOf !== undefined) notRouted.refusal = truncatedPart(step.partOf, step.id, stepCap);

              const ranQuery = answerQuery as ExecutedQuery | null;
              if (ranQuery) stepResult.queryId = ranQuery.id;
              emit({
                type: 'tool_end',
                phase: 'executor',
                stepId: step.id,
                name: 'query_database',
                result: `${data.rowCount} rows returned`,
                warehouse: ranMetrics,
                // DA4.20: the statement that ran, so the Insights panel fills live
                ...(ranQuery ? { queryId: ranQuery.id, executedQuery: ranQuery } : {}),
              });
              // Early result: the client can render the table before the narrative starts
              if (step.partOf === undefined) emit(buildStepResultEvent(step.id, data, formats));
              trackedToolCalls.push({ phase: 'executor', stepId: step.id, name: 'query_database', args: { sql: ranSql }, result: `${data.rowCount} rows` });

              // ── Fan-out reconcile query (DA2.8): the measure on its own dataset, same filters ──
              const fanOut = groundedById.get(step.id)?.fanOut;
              if (fanOut && fanOut.classification !== 'safe' && reconcileSql) {
                stepResult.reconcile = reconcileFillError
                  ? { sql: reconcileSql, columns: [], row: null, error: reconcileFillError }
                  : await runReconcileQuery(
                      reconcileSql,
                      step.id,
                      reconcileSql === spec.reconcileSql ? 'model' : 'repaired',
                      filledLiterals,
                    );
                trackedToolCalls.push({
                  phase: 'executor',
                  stepId: step.id,
                  name: 'reconcile_query',
                  args: { sql: reconcileSql },
                  result: stepResult.reconcile.error ? `error: ${stepResult.reconcile.error}` : '1 row',
                });
              }
            } else {
              stepResult.error = `SQL Error: ${outcome.error}`;
              stepResult.failedStage = outcome.stage;
              // #649: the statement was not sent, because it does not read the one connection of its step
              if (outcome.notRouted) notRouted.refusal = outcome.notRouted;
              // A statement that reached the warehouse and failed is still listed (DA4.20)
              const failedQuery = answerQuery as ExecutedQuery | null;
              if (failedQuery) stepResult.queryId = failedQuery.id;
              emit({
                type: 'tool_error',
                phase: 'executor',
                stepId: step.id,
                name: 'query_database',
                error: outcome.error,
                warehouse: outcome.metrics,
                ...(failedQuery ? { queryId: failedQuery.id, executedQuery: failedQuery } : {}),
              });
            }
          }
        }

        // ── Chart (built in code from the structured result; no LLM call) ──
        if (step.chartType) {
          // `chartCaveats` are read by a person; the technical reason goes to the event and the tracked call (#953)
          const chartMissing = (error: string, cause?: ChartMissingCause) => {
            emit({ type: 'tool_error', phase: 'executor', stepId: step.id, name: 'create_chart', error });
            trackedToolCalls.push({
              phase: 'executor',
              stepId: step.id,
              name: 'create_chart',
              args: { chartType: step.chartType, reason: error },
              result: 'no chart',
            });
            return chartMissingCaveat(cause);
          };
          // The step's own result, or for a python step the latest dependency with rows
          let sourceStepId: number | undefined = structuredResults.has(step.id) ? step.id : undefined;
          if (sourceStepId === undefined) {
            sourceStepId = [...step.dependsOn].reverse().find((id) => structuredResults.has(id));
          }
          const source = sourceStepId !== undefined ? structuredResults.get(sourceStepId) : undefined;

          if (source) {
            // NF.3: the number formats of the step the chart draws, which may be an earlier one
            const formats = (sourceStepId === step.id ? stepResult : stepResults.find((r) => r.stepId === sourceStepId))
              ?.columns?.map((c) => c.format);
            const sourceSpec = [...combineSpecs, ...(state.querySpecs ?? [])].find((q) => q.stepId === sourceStepId);
            const chartNotes: string[] = [];
            let intent: ChartIntent | null = null;
            const requested = dropPlaceholderSeries(sourceSpec?.chart, sourceSpec?.expectedColumns ?? [], source.columns);
            const problem = validateChartIntent(requested, sourceSpec?.expectedColumns ?? []);
            if (!problem) {
              // The Planner's chartType is the request; the SQL Builder chose the columns
              intent = { ...requested!, type: step.chartType };
            }

            let replaced: string | null = null;
            let built = intent ? buildChartSpec(intent, source.columns, source.rows, formats) : null;
            if (!built || !built.ok) {
              // Intent absent or unusable: choose the columns in code
              const reason = built && !built.ok ? built.error : requested ? problem : null;
              const fallback = chooseFallbackIntent(
                step.chartType,
                source.columns,
                source.rows,
                requested?.title || step.description,
                sourceSpec?.groupByColumns,
              );
              const fallbackBuilt = fallback ? buildChartSpec(fallback, source.columns, source.rows, formats) : null;
              if (fallbackBuilt?.ok) {
                if (reason) chartNotes.push(CHART_COLUMNS_CHOSEN_CAVEAT);
                replaced = reason;
                built = fallbackBuilt;
              } else {
                const cause = source.rows.length === 0 ? 'no_rows' : (built?.cause ?? fallbackBuilt?.cause);
                built = { ok: false, error: reason ?? 'no suitable columns to chart', cause };
              }
            }

            if (built.ok) {
              stepResult.chartSpec = built.spec;
              chartNotes.push(...built.notes);
              emit({ type: 'tool_end', phase: 'executor', stepId: step.id, name: 'create_chart', result: `${built.spec.type} chart: ${built.spec.title}` });
              trackedToolCalls.push({ phase: 'executor', stepId: step.id, name: 'create_chart', args: { chartType: step.chartType, ...(replaced ? { columnsChosenBecause: replaced } : {}) }, result: built.spec.title });
            } else {
              chartNotes.push(chartMissing(built.error, built.cause));
            }
            if (chartNotes.length > 0) stepResult.chartCaveats = chartNotes;
          } else if (!stepResult.error) {
            // A step of its own that draws an earlier result, and there is none
            stepResult.chartCaveats = [chartMissing('no step result to chart', 'no_result')];
          }
        }

        // ── Python Execution ──
        if (
          (step.strategy === 'python' || step.strategy === 'sql_then_python') &&
          !step.chartType
        ) {
          try {
            const prompt = buildPythonGenerationPrompt(
              step.description,
              step.strategy,
              stepResult.sqlResult?.data || null,
              priorContext,
              datasetSchemas,
              offersWebSearch(webSearchTool),
            );

            const codeMessages = [
              new SystemMessage('You are a Python code generator. Output ONLY executable Python code. No markdown fences, no explanation.'),
              new HumanMessage(prompt),
            ];
            const { response: codeResponse } = await tracer.trace<any>(
              { phase: 'executor', stepId: step.id, purpose: `python_gen_step_${step.id}`, structuredOutput: false },
              codeMessages,
              (options) => invoker.invoke(codeMessages, options),
            );
            nodeTokens = mergeTokenUsage(nodeTokens, extractTokenUsage(codeResponse));

            let code = extractTextContent(codeResponse.content);
            // Strip markdown fences if present
            code = code.replace(/^```(?:python)?\n?/m, '').replace(/\n?```\s*$/m, '').trim();

            if (code) {
              emit({ type: 'tool_start', phase: 'executor', stepId: step.id, name: 'run_python', args: { code: code.substring(0, 200) + '...' } });
              const pyResult = await sandboxService.executeCode(code, 30);

              let stdout = pyResult.stdout || '';
              if (pyResult.stderr && pyResult.returnCode !== 0) {
                stdout += `\nError: ${pyResult.stderr}`;
              }

              const charts = (pyResult.files || []).map(
                (f: any) => `data:${f.mimeType};base64,${f.base64}`,
              );

              stepResult.pythonResult = { stdout, charts };

              emit({ type: 'tool_end', phase: 'executor', stepId: step.id, name: 'run_python', result: stdout.substring(0, 500) });
              trackedToolCalls.push({ phase: 'executor', stepId: step.id, name: 'run_python', args: { code: code.substring(0, 200) }, result: stdout.substring(0, 500) });
            }
          } catch (pyError) {
            const pyMsg = traceErrorText(pyError);
            if (!stepResult.error) stepResult.error = '';
            stepResult.error += `Python Error: ${pyMsg}`;
            emit({ type: 'tool_error', phase: 'executor', stepId: step.id, name: 'run_python', error: pyMsg });
          }
        }

        stepResults.push(stepResult);
        emit({ type: 'step_complete', stepId: step.id });
        if (sourceChanged.refusal ?? notRouted.refusal) break; // the question is refused: the other steps would not answer it
      }

      const refusal = sourceChanged.refusal ?? notRouted.refusal;
      emit({ type: 'phase_artifact', phase: 'executor', artifact: stepResults });
      emit({ type: 'token_update', phase: 'executor', tokensUsed: nodeTokens });
      emit({ type: 'phase_complete', phase: 'executor' });

      return {
        stepResults,
        ...filledQuerySpecs(),
        resultData: resultDataOf(),
        executedQueries: recorder.list(),
        ...(refusal ? { cannotAnswer: refusal } : {}),
        currentPhase: 'executor',
        toolCalls: trackedToolCalls,
        tokensUsed: nodeTokens,
      };
    } catch (error) {
      const msg = traceErrorText(error);
      emit({ type: 'phase_complete', phase: 'executor' });
      return {
        stepResults,
        ...filledQuerySpecs(),
        resultData: resultDataOf(),
        executedQueries: recorder.list(),
        currentPhase: 'executor',
        error: `Executor error: ${msg}`,
        tokensUsed: nodeTokens,
      };
    }
  };
}

/**
 * The datasets an empty-result probe may resolve a filter column to (DA3.2):
 * the context pack's datasets the step reads (`datasetsUsed`, else the
 * grounded step's datasets), else every pack dataset.
 */
function probeDatasetsFor(
  state: DataAgentStateType,
  datasetsUsed: string[] | undefined,
  grounded: { datasets: string[]; bridgeDatasets: string[] } | undefined,
): ProbeDataset[] {
  const all: ProbeDataset[] = state.joinPlan?.relevantDatasets?.length
    ? state.joinPlan.relevantDatasets
    : (state.contextPack?.datasets ?? []).map((d) => ({ name: d.name, source: d.source, yaml: d.yaml, ...queryDatasetFields(d) }));
  const wanted = new Set(
    (datasetsUsed && datasetsUsed.length > 0 ? datasetsUsed : [...(grounded?.datasets ?? []), ...(grounded?.bridgeDatasets ?? [])]).map((n) =>
      n.toLowerCase(),
    ),
  );
  const used = all.filter((d) => wanted.has(d.name.toLowerCase()));
  return used.length > 0 ? used : all;
}

/** The same string-literal changes in the reconcile query (DA3.2), so it keeps the main query's filters. */
function applyLiteralChanges(sql: string, changes: Array<{ from: string; to: string }>): string {
  let out = sql;
  for (const c of changes) {
    if (c.from.startsWith("'")) out = out.split(c.from).join(c.to);
  }
  return out;
}
