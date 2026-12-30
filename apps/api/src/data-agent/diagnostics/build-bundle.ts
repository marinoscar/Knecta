import { costOfAnswer, type PriceOverride } from '../../llm/pricing';
import { deriveMode, deriveOutcome } from './outcome';
import {
  DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
  type DiagnosticBundle,
  type DiagnosticErrorInfo,
  type DiagnosticLlmCall,
  type DiagnosticSqlError,
} from './bundle.types';
import { copyDecisions } from './decisions';
import { classifyError, classifyIfRecognised, copyErrorInfo, errorEngineOf, NO_MODEL_NAMES, type ErrorEngine, type ModelNames } from './error-info';
import { copySqlErrors } from './sql-error-log';
import { readTracesPurged } from './types';
import { isQueryDataset } from '../../semantic-models/sources/dataset-source';

/**
 * `buildBundle` (DIAG.2, #516): the level `full` diagnostic bundle of one
 * assistant message, from plain data. Pure: no service, no database, no clock
 * (`now` is an input).
 *
 * The builder copies named fields only. Stored places that hold result rows
 * or cell values are never read into a bundle:
 * - `stepResults[].sqlResult.data` and `.rows` (only `rowCount`, `columns`,
 *   `truncated`, `rowCap` are read);
 * - `stepResults[].pythonResult.stdout` (only its length) and `.charts` (only the count);
 * - `stepResults[].chartSpec` categories, series, slices and points (only the type);
 * - `stepResults[].reconcile.row` (only whether a row came back);
 * - `stepResults[].emptyResultProbe.changes[].from/to` (only column and operator);
 * - `toolCalls[].result` (only the row count of `query_database`);
 * - `research.report.findings[].chart`; `followUps[].text` (only the kinds);
 * - `evidence.concepts[].definition` and `research.brief.concepts[].definition`
 *   (ontology text, not needed to diagnose a run).
 *
 * Texts are copied as stored: the answer, prompts and responses of a `full`
 * bundle can hold values. `redactBundle` makes the `shareable` level.
 */

/** The assistant message row (`data_chat_messages`). */
export interface BundleMessageInput {
  id: string;
  chatId: string;
  role?: string | null;
  content?: string | null;
  metadata?: unknown;
  status?: string | null;
  createdAt?: Date | string | null;
}

/** The chat row (`data_chats`). */
export interface BundleChatInput {
  id: string;
  ontologyId?: string | null;
  ownerId?: string | null;
  benchmarkId?: string | null;
}

/** The user message the answer replied to. */
export interface BundleQuestionInput {
  id?: string | null;
  content?: string | null;
  createdAt?: Date | string | null;
}

/** An `llm_traces` row. */
export interface BundleTraceInput {
  phase: string;
  callIndex?: number | null;
  stepId?: number | null;
  purpose?: string | null;
  provider?: string | null;
  model?: string | null;
  temperature?: number | null;
  reasoningEffort?: string | null;
  structuredOutput?: boolean | null;
  promptMessages?: unknown;
  responseContent?: string | null;
  reasoningSummary?: string | null;
  toolCalls?: unknown;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  startedAt?: Date | string | null;
  completedAt?: Date | string | null;
  durationMs?: number | null;
  timeToFirstTokenMs?: number | null;
  error?: string | null;
}

/** A feedback row of the message (the answer feedback table). */
export interface BundleFeedbackInput {
  id?: string | null;
  userId?: string | null;
  rating?: string | null;
  reason?: string | null;
  comment?: string | null;
  reviewRequested?: boolean | null;
  reviewStatus?: string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  resolvedAt?: Date | string | null;
}

/** The answer review row of the message (DIAG2.3, #545). Its people are not copied. */
export interface BundleReviewInput {
  rootCause?: string | null;
  expectedOutcome?: string | null;
  expectedDatasets?: readonly string[] | null;
  expectedConcepts?: readonly string[] | null;
  correctedSql?: string | null;
  note?: string | null;
  keepTraces?: boolean | null;
  updatedAt?: Date | string | null;
}

export interface BuildBundleInput {
  message: BundleMessageInput;
  chat: BundleChatInput;
  /** The question the message answered; null when it could not be found. */
  question?: BundleQuestionInput | null;
  /** The message's trace rows in call order; empty when none is stored. */
  traces?: readonly BundleTraceInput[] | null;
  feedback?: readonly BundleFeedbackInput[] | null;
  /** The message's answer review; null when there is none. */
  review?: BundleReviewInput | null;
  /** Price overrides (`benchmarks.prices`, with the stated prices of the models); the built-in table is used without them. */
  prices?: readonly PriceOverride[] | null;
  /**
   * Accepted so one input object serves `buildBundle` and `redactBundle`;
   * the builder itself does not read it.
   */
  sensitiveValues?: readonly string[] | null;
  /** Names of the ontology's semantic model, for the identifiers of `errorInfo`; none when it could not be read. */
  modelNames?: ModelNames | null;
  now: Date;
}

type Rec = Record<string, any>;

const rec = (value: unknown): Rec | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null;
const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
const recs = (value: unknown): Rec[] => list(value).filter((v): v is Rec => rec(v) !== null);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const bool = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);
const strings = (value: unknown): string[] => list(value).filter((v): v is string => typeof v === 'string');

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : typeof value === 'string' || typeof value === 'number' ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

function ms(value: unknown): number | null {
  const at = iso(value);
  return at ? new Date(at).getTime() : null;
}

/** Number-valued keys of an object (timings, limits). */
function numbers(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(rec(value) ?? {})) if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  return out;
}

/** Number, boolean and null keys of an object (budget, totals). */
function scalars(value: unknown): Record<string, number | boolean | null> {
  const out: Record<string, number | boolean | null> = {};
  for (const [k, v] of Object.entries(rec(value) ?? {})) {
    if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean' || v === null) out[k] = v;
  }
  return out;
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}) ?? '{}';
  } catch {
    return '{}';
  }
}

function edge(e: Rec) {
  return {
    relationship: str(e.relationshipName) ?? str(e.relationship) ?? str(e.name),
    from: str(e.fromDataset) ?? str(e.from),
    to: str(e.toDataset) ?? str(e.to),
    fromColumns: strings(e.fromColumns),
    toColumns: strings(e.toColumns),
  };
}

function checkList(value: unknown) {
  return recs(value)
    .filter((c) => typeof c.name === 'string')
    .map((c) => ({ name: c.name as string, outcome: str(c.outcome), detail: text(c.detail) }));
}

function answerModelOf(meta: Rec): DiagnosticBundle['header']['answerModel'] {
  const model = rec(meta.answerModel);
  const name = str(model?.name);
  return name ? { name, provider: str(model?.provider) } : null;
}

export function buildBundle(input: BuildBundleInput): DiagnosticBundle {
  const message = input.message;
  const meta = rec(message.metadata) ?? {};
  const traces = (input.traces ?? []).filter((t) => t && typeof t.phase === 'string');
  const research = rec(meta.research);
  const mode = deriveMode(meta);
  const diagnostics = rec(meta.diagnostics);
  const routing = rec(meta.routing);
  const status = str(message.status) ?? 'complete';

  const tokens = rec(meta.tokensUsed);
  const traceTokens = traces.reduce(
    (sum, t) => ({
      prompt: sum.prompt + (num(t.promptTokens) ?? 0),
      completion: sum.completion + (num(t.completionTokens) ?? 0),
      total: sum.total + (num(t.totalTokens) ?? 0),
    }),
    { prompt: 0, completion: 0, total: 0 },
  );
  const tokenCount = tokens
    ? { prompt: num(tokens.prompt) ?? 0, completion: num(tokens.completion) ?? 0, total: num(tokens.total) ?? 0 }
    : traceTokens;
  const llmCallCount = num(meta.llmCallCount) ?? (traces.length > 0 ? traces.length : null);

  // Cost: the trace rows priced with the table; without rows, the research budget's figure when there is one
  const priced =
    traces.length > 0
      ? costOfAnswer(
          traces.map((t) => ({
            provider: t.provider ?? '',
            model: t.model ?? '',
            promptTokens: num(t.promptTokens) ?? 0,
            completionTokens: num(t.completionTokens) ?? 0,
            startedAt: iso(t.startedAt),
          })),
          [...(input.prices ?? [])],
        )
      : null;
  const budget = rec(research?.budget);
  const cost = priced
    ? { usd: priced.usd, known: priced.known, unpricedModels: priced.unpricedModels }
    : { usd: num(budget?.costUsd), known: budget?.costKnown === true && num(budget?.costUsd) !== null, unpricedModels: [] };

  const outcome: DiagnosticBundle['outcome']['outcome'] = deriveOutcome(status, meta);

  const cannot = rec(meta.cannotAnswer);
  const executed = recs(meta.executedQueries);
  const tracked = recs(meta.toolCalls);

  // Safe error descriptions (DIAG2.2): from the stored texts, plus what the run recorded about errors it did not keep
  const names = input.modelNames ?? NO_MODEL_NAMES;
  const sqlErrors = copySqlErrors(diagnostics?.sqlErrors);
  const warehouse =
    errorEngineOf(str(executed.find((q) => q.engine === 'warehouse' && errorEngineOf(str(q.dialect)))?.dialect)) ??
    sqlErrors.find((e) => e.engine !== null && e.kind !== 'combine')?.engine ??
    null;
  const errors: ErrorReader = { names, warehouse, sqlErrors };

  // Retention (DIAG.5, #519) deleted the rows: the message carries the marker (rows that
  // straddle the cut-off can outlive it by a day; a partial list is not shown as the run),
  // or the run made model calls and none of its rows is left
  const purgeMarker = readTracesPurged(meta);
  const madeCalls = (llmCallCount ?? 0) > 0 || tokenCount.total > 0;
  const llmCalls: DiagnosticBundle['llmCalls'] = purgeMarker
    ? {
        purged: true,
        purgedAt: purgeMarker.purgedAt,
        ...(purgeMarker.retentionDays !== null ? { retentionDays: purgeMarker.retentionDays } : {}),
      }
    : traces.length === 0 && madeCalls
      ? { purged: true }
      : traces.map(buildCall);

  const content = typeof message.content === 'string' ? message.content : '';

  return {
    header: {
      schemaVersion: DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
      level: 'full',
      generatedAt: input.now.toISOString(),
      ids: {
        messageId: message.id,
        chatId: input.chat.id ?? message.chatId,
        ontologyId: str(input.chat.ontologyId),
        userId: str(input.chat.ownerId),
      },
      createdAt: iso(message.createdAt),
      benchmark: !!input.chat.benchmarkId,
      context: rec(diagnostics?.context),
      answerModel: answerModelOf(meta),
    },
    question: {
      text: text(input.question?.content),
      messageId: str(input.question?.id),
      createdAt: iso(input.question?.createdAt),
    },
    outcome: {
      status,
      outcome,
      mode,
      tier: str(routing?.tier),
      route: str(routing?.route),
      fastPath: bool(routing?.fastPath),
      escalated: bool(routing?.escalated),
      escalationReason: text(routing?.escalationReason),
      escalationErrorInfo: classifyIfRecognised(warehouse, text(routing?.escalationReason), names),
      simpleTierRepairs: num(routing?.repairs),
      routingViolations: strings(routing?.violations),
      routingViolationsErrorInfo: strings(routing?.violations).map((v) => classifyIfRecognised(warehouse, v, names)),
      revisionsUsed: num(meta.revisionsUsed),
      durationMs: num(meta.durationMs),
      llmCalls: llmCallCount,
      tokens: tokenCount,
      cost,
      error: text(meta.error),
      errorInfo: infoOf(errors, warehouse, text(meta.error)),
      failedPhase: str(meta.failedPhase),
      cannotAnswer: cannot
        ? {
            reason: str(cannot.reason) ?? '',
            detail: text(cannot.detail),
            detailErrorInfo: classifyIfRecognised(warehouse, text(cannot.detail), names),
            missingDatasets: strings(cannot.missingDatasets),
            missingJoins: strings(cannot.missingJoins),
            ...(Array.isArray(cannot.sourceKeys) ? { sourceKeys: strings(cannot.sourceKeys) } : {}),
            missingConcepts: strings(cannot.missingConcepts),
            concepts: recs(cannot.concepts).map((c) => str(c.name)).filter((n): n is string => !!n),
            ...(Array.isArray(cannot.changedElements)
              ? {
                  changedElements: recs(cannot.changedElements)
                    .filter((e) => typeof e.name === 'string')
                    .map((e) => ({ kind: str(e.kind), name: e.name as string, findingCode: str(e.findingCode) })),
                }
              : {}),
          }
        : null,
      clarificationQuestions: recs(meta.clarificationQuestions)
        .filter((q) => typeof q.question === 'string')
        .map((q) => ({
          question: q.question as string,
          assumption: text(q.assumption),
          options: recs(q.options)
            .filter((o) => typeof o.label === 'string' && typeof o.interpretation === 'string')
            .map((o) => ({ label: o.label as string, interpretation: o.interpretation as string })),
        })),
      datasetsUsed: strings(meta.datasetsUsed),
      ...(Array.isArray(meta.sourcesUsed)
        ? { sourceKeys: recs(meta.sourcesUsed).map((s) => str(s.sourceKey)).filter((k): k is string => !!k), crossSource: meta.crossSource === true }
        : {}),
      followUpKinds: recs(meta.followUps).map((f) => str(f.kind)).filter((k): k is string => !!k),
    },
    timeline: buildTimeline(meta, traces),
    plan: buildPlan(meta, routing),
    grounding: buildGrounding(meta),
    steps: buildSteps(meta, executed, tracked, errors),
    sqlErrors,
    queries: executed.map((q) => ({
      id: str(q.id),
      stepId: num(q.stepId),
      subQuestionId: str(q.subQuestionId),
      findingId: str(q.findingId),
      kind: str(q.kind),
      origin: str(q.origin),
      engine: str(q.engine),
      dialect: str(q.dialect),
      ...sourceKeyOf(q),
      ...(text(q.purpose) !== null ? { purpose: text(q.purpose) } : {}),
      sql: text(q.sql),
      standaloneSql: text(q.standaloneSql),
      runnableOnSource: bool(q.runnableOnSource),
      rowCount: num(q.rowCount),
      truncated: bool(q.truncated),
      durationMs: num(q.durationMs),
      executedAt: str(q.executedAt),
      error: text(q.error),
      errorInfo: infoOf(
        errors,
        errorEngineOf(str(q.dialect)),
        text(q.error),
        sqlErrors.filter((e) => e.attempt === 'final' && e.queryId !== null && e.queryId === q.id),
      ),
    })),
    checks: buildChecks(meta, routing),
    research: buildResearch(research),
    toolCalls: tracked
      .filter((t) => typeof t.name === 'string')
      .map((t) => {
        // The result is never copied: a `run_python` result is output computed from rows
        const rows = t.name === 'query_database' ? /^(\d+) rows?\b/.exec(str(t.result) ?? '') : null;
        return {
          phase: str(t.phase),
          stepId: num(t.stepId),
          name: t.name as string,
          args: jsonText(t.args),
          rowCount: rows ? Number(rows[1]) : null,
        };
      }),
    llmCalls,
    feedback: (input.feedback ?? []).map((f) => ({
      id: str(f.id),
      userId: str(f.userId),
      rating: str(f.rating),
      reason: str(f.reason),
      comment: text(f.comment),
      reviewRequested: bool(f.reviewRequested),
      reviewStatus: str(f.reviewStatus),
      createdAt: iso(f.createdAt),
      updatedAt: iso(f.updatedAt),
      resolvedAt: iso(f.resolvedAt),
    })),
    review: input.review
      ? {
          rootCause: str(input.review.rootCause),
          expectedOutcome: str(input.review.expectedOutcome),
          expectedDatasets: strings(input.review.expectedDatasets),
          expectedConcepts: strings(input.review.expectedConcepts),
          correctedSql: text(input.review.correctedSql),
          note: text(input.review.note),
          tracesKept: input.review.keepTraces === true,
          reviewedAt: iso(input.review.updatedAt),
        }
      : null,
    signals: recs(diagnostics?.signals)
      .filter((s) => typeof s.code === 'string')
      .map((s) => ({
        code: s.code as string,
        ...(typeof s.phase === 'string' ? { phase: s.phase } : {}),
        ...(typeof s.stepId === 'number' ? { stepId: s.stepId } : {}),
        ...(typeof s.count === 'number' ? { count: s.count } : {}),
        ...(typeof s.name === 'string' ? { name: s.name } : {}),
      })),
    answer: { text: content.length > 0 ? content : null, chars: content.length },
    redaction: {
      level: 'full',
      counts: emptyRedactionCounts(),
      notes: [
        'Level full: texts are copied as stored. The answer, prompts and responses can hold result values and value-index values. Result rows have no field in the bundle.',
      ],
    },
  };
}

export function emptyRedactionCounts(): DiagnosticBundle['redaction']['counts'] {
  return {
    sqlStatements: 0,
    sqlLiterals: 0,
    sqlComments: 0,
    values: 0,
    quotedLiterals: 0,
    numbers: 0,
    promptBlocks: 0,
    columns: 0,
    texts: 0,
    redactedTexts: 0,
    omitted: 0,
  };
}

function buildCall(t: BundleTraceInput): DiagnosticLlmCall {
  return {
    phase: t.phase,
    callIndex: num(t.callIndex),
    stepId: num(t.stepId),
    purpose: str(t.purpose),
    provider: str(t.provider),
    model: str(t.model),
    temperature: num(t.temperature),
    reasoningEffort: str(t.reasoningEffort),
    structuredOutput: bool(t.structuredOutput),
    promptMessages: recs(t.promptMessages).map((m) => ({
      role: str(m.role) ?? 'unknown',
      content: typeof m.content === 'string' ? m.content : jsonText(m.content),
    })),
    responseContent: str(t.responseContent) ?? '',
    toolCalls: recs(t.toolCalls)
      .filter((c) => typeof c.name === 'string')
      .map((c) => ({ name: c.name as string, args: jsonText(c.args) })),
    tokens: {
      prompt: num(t.promptTokens) ?? 0,
      completion: num(t.completionTokens) ?? 0,
      total: num(t.totalTokens) ?? 0,
    },
    startedAt: iso(t.startedAt),
    completedAt: iso(t.completedAt),
    durationMs: num(t.durationMs),
    timeToFirstTokenMs: num(t.timeToFirstTokenMs),
    error: text(t.error),
    errorInfo: t.error ? classifyError('llm', t.error) : null,
    reasoningSummary: text(t.reasoningSummary),
    // The texts are here at level full; `redactBundle` describes the ones it removes
    structure: null,
  };
}

function buildTimeline(meta: Rec, traces: readonly BundleTraceInput[]): DiagnosticBundle['timeline'] {
  const startedAt = num(meta.startedAt);
  const events = recs(meta.activity)
    .filter((e) => typeof e.phase === 'string' && typeof e.kind === 'string')
    .map((e) => ({
      atMs: num(e.atMs),
      phase: e.phase as string,
      kind: e.kind as string,
      subQuestionId: str(e.subQuestionId),
      detail: rec(e.detail) ?? {},
    }));

  interface Acc { phase: string; start: number | null; end: number | null; llmCalls: number; llmMs: number; events: number }
  const phases = new Map<string, Acc>();
  const touch = (phase: string, from: number | null, to: number | null): Acc => {
    let acc = phases.get(phase);
    if (!acc) {
      acc = { phase, start: null, end: null, llmCalls: 0, llmMs: 0, events: 0 };
      phases.set(phase, acc);
    }
    if (from !== null) acc.start = acc.start === null ? from : Math.min(acc.start, from);
    if (to !== null) acc.end = acc.end === null ? to : Math.max(acc.end, to);
    return acc;
  };

  // Merge both sources in time order so phases list in order of first appearance
  const marks: Array<{ at: number; apply: () => void }> = [];
  events.forEach((e, i) => marks.push({ at: e.atMs ?? i, apply: () => (touch(e.phase, e.atMs, e.atMs).events += 1) }));
  traces.forEach((t, i) => {
    const start = ms(t.startedAt);
    const end = ms(t.completedAt);
    const from = startedAt !== null && start !== null ? Math.max(0, start - startedAt) : null;
    const to = startedAt !== null && end !== null ? Math.max(0, end - startedAt) : null;
    marks.push({
      at: from ?? Number.MAX_SAFE_INTEGER - traces.length + i,
      apply: () => {
        const acc = touch(t.phase, from, to);
        acc.llmCalls += 1;
        acc.llmMs += num(t.durationMs) ?? 0;
      },
    });
  });
  marks.sort((a, b) => a.at - b.at).forEach((m) => m.apply());

  return {
    startedAt: startedAt !== null ? iso(startedAt) : null,
    phases: [...phases.values()].map((p) => ({
      phase: p.phase,
      startMs: p.start,
      durationMs: p.start !== null && p.end !== null ? p.end - p.start : null,
      llmCalls: p.llmCalls,
      llmMs: p.llmMs,
      events: p.events,
    })),
    events,
  };
}

function buildPlan(meta: Rec, routing: Rec | null): DiagnosticBundle['plan'] {
  const plan = rec(meta.plan);
  if (!plan) return null;
  return {
    complexity: str(plan.complexity),
    intent: text(plan.intent),
    metrics: strings(plan.metrics),
    dimensions: strings(plan.dimensions),
    timeWindow: text(plan.timeWindow),
    filters: strings(plan.filters),
    grain: text(plan.grain),
    confidenceLevel: str(plan.confidenceLevel),
    shouldClarify: bool(plan.shouldClarify),
    followUpOf: str(plan.followUpOf),
    ambiguities: recs(plan.ambiguities)
      .filter((a) => typeof a.question === 'string')
      .map((a) => ({ question: a.question as string, assumption: text(a.assumption) })),
    acceptanceChecks: strings(plan.acceptanceChecks),
    requiredConcepts: recs(plan.requiredConcepts)
      .filter((c) => typeof c.phrase === 'string')
      .map((c) => ({ phrase: c.phrase as string, kind: str(c.kind), mappedTo: str(c.mappedTo) })),
    stepCount: list(plan.steps).length,
  };
}

function buildGrounding(meta: Rec): DiagnosticBundle['grounding'] {
  const d = rec(meta.discovery);
  const jp = rec(meta.joinPlan);
  const used = rec(meta.verifiedQueryUsed);
  return {
    discovery: d
      ? {
          retrievalMode: str(d.retrievalMode),
          joinStatus: str(d.joinStatus),
          trimmed: bool(d.trimmed),
          datasetsWithYaml: num(d.datasetsWithYaml),
          preferencesLoaded: num(d.preferencesLoaded),
          timings: {
            ...numbers({
              embeddingDurationMs: d.embeddingDurationMs,
              vectorSearchDurationMs: d.vectorSearchDurationMs,
              yamlFetchDurationMs: d.yamlFetchDurationMs,
            }),
            ...numbers(d.timings),
          },
          matchedDatasets: recs(d.matchedDatasets)
            .filter((m) => typeof m.name === 'string')
            .map((m) => ({ name: m.name as string, score: num(m.score) })),
          packDatasets: recs(d.packDatasets)
            .filter((p) => typeof p.name === 'string')
            .map((p) => ({ name: p.name as string, source: tableSource(p.source), role: str(p.role), trimmed: bool(p.trimmed) })),
          retrieval: recs(d.retrieval)
            .filter((h) => typeof h.node === 'string')
            .map((h) => ({ node: h.node as string, type: str(h.type), source: str(h.source), score: num(h.score), dataset: str(h.dataset) })),
          warnings: strings(d.warnings),
        }
      : null,
    decisions: copyDecisions(d?.decisions),
    joinPlan: jp
      ? {
          version: num(jp.version),
          // The YAML and description of each dataset are schema text already in the prompts; names and tables are enough here
          datasets: recs(jp.relevantDatasets)
            .filter((r) => typeof r.name === 'string')
            .map((r) => ({ name: r.name as string, source: tableSource(r.source) })),
          notes: text(jp.notes),
          warnings: strings(jp.warnings),
          joinPaths: recs(jp.joinPaths).map((p) => ({ datasets: strings(p.datasets), edges: recs(p.edges).map(edge) })),
          steps: recs(jp.steps).map((s) => {
            const fanOut = rec(s.fanOut);
            return {
              stepId: num(s.stepId),
              strategy: str(s.strategy),
              status: str(s.status),
              datasets: strings(s.datasets),
              bridgeDatasets: strings(s.bridgeDatasets),
              droppedDatasets: strings(s.droppedDatasets),
              disconnected: list(s.disconnected).map((pair) => strings(pair)),
              tree: recs(rec(s.tree)?.edges).map(edge),
              alternatives: list(s.alternatives).length,
              alternativesTruncated: bool(s.alternativesTruncated),
              relationshipsUsed: strings(s.relationshipsUsed),
              joinCheckSource: str(s.joinCheckSource),
              joinCheckReason: text(s.joinCheckReason),
              fanOut: fanOut
                ? {
                    classification: str(fanOut.classification),
                    measureDatasets: strings(fanOut.measureDatasets),
                    reasons: strings(fanOut.reasons),
                  }
                : null,
              warnings: strings(s.warnings),
            };
          }),
          timings: numbers(jp.timings),
        }
      : null,
    verifiedExamples: recs(meta.verifiedExamples)
      .filter((e) => typeof e.id === 'string')
      .map((e) => ({ id: e.id as string, score: num(e.score) })),
    verifiedQueryUsed: used && typeof used.id === 'string' ? { id: used.id, question: text(used.question) } : null,
  };
}

interface ErrorReader {
  names: ModelNames;
  /** Engine of the run's warehouse; null when nothing recorded it. */
  warehouse: ErrorEngine | null;
  sqlErrors: readonly DiagnosticSqlError[];
}

/**
 * The description of a stored error text: null without one. The driver's code
 * is not in the text; it comes from the entry the run recorded for the same
 * error (`recorded`), whose category also decides when the text is not recognised.
 */
function infoOf(
  errors: ErrorReader,
  engine: ErrorEngine | null,
  error: string | null,
  recorded: readonly DiagnosticSqlError[] = [],
): DiagnosticErrorInfo | null {
  if (error === null) return null;
  const info = classifyError(engine, error, null, errors.names);
  const entry = recorded[recorded.length - 1];
  if (!entry) return info;
  return {
    category: info.category === 'other' ? entry.category : info.category,
    engineCode: entry.engineCode ?? info.engineCode,
    identifiers: info.identifiers,
  };
}

/**
 * The recorded errors of a step's statement, oldest first: by the query it ran
 * (ids are unique in a run), else by its step id. The step id counts for the
 * run's own steps only: a sub-question numbers its steps from 1 again.
 */
function stepErrors(errors: ErrorReader, r: Rec, kind: DiagnosticSqlError['kind']): DiagnosticSqlError[] {
  const all = errors.sqlErrors.filter((e) => e.kind === kind);
  const queryId = kind === 'answer' ? str(r.queryId) : null;
  const byQuery = queryId === null ? [] : all.filter((e) => e.queryId === queryId);
  return byQuery.length > 0 ? byQuery : all.filter((e) => e.subQuestionId === null && e.stepId === num(r.stepId));
}

/**
 * The first attempt's error of a step whose statement a repair replaced. A
 * step can run again after a review, so an entry counts only when it belongs
 * to the last run of the step.
 */
function firstErrorOf(errors: ErrorReader, r: Rec): DiagnosticErrorInfo | null {
  const entries = stepErrors(errors, r, 'answer');
  const last = entries[entries.length - 1];
  const before = entries[entries.length - 2];
  if (last?.attempt === 'first') return r.repaired === true ? copyErrorInfo(last) : null;
  return last && before?.attempt === 'first' && before.queryId === last.queryId && text(r.error) !== null ? copyErrorInfo(before) : null;
}

const sourceKeyOf = (value: Rec): { sourceKey?: string } => (typeof value.sourceKey === 'string' ? { sourceKey: value.sourceKey } : {});

/** The join in memory of a cross-connection step (#649), copied field by field. */
function buildCombine(value: Rec): NonNullable<DiagnosticBundle['steps'][number]['combine']> {
  return {
    inputs: recs(value.inputs).map((i) => ({
      stepId: num(i.stepId),
      sourceKey: str(i.sourceKey),
      datasets: strings(i.datasets),
      rowCount: num(i.rowCount),
    })),
    links: recs(value.links).map((l) => ({
      relationship: str(l.relationship),
      from: str(l.from),
      to: str(l.to),
      fromKeys: num(l.fromKeys),
      toKeys: num(l.toKeys),
      matchedKeys: num(l.matchedKeys),
      unmatchedRows: num(l.unmatchedRows),
    })),
  };
}

function buildSteps(meta: Rec, executed: Rec[], tracked: Rec[], errors: ErrorReader): DiagnosticBundle['steps'] {
  const planSteps = new Map<number, Rec>();
  for (const s of recs(rec(meta.plan)?.steps)) if (typeof s.id === 'number') planSteps.set(s.id, s);

  return recs(meta.stepResults).map((r) => {
    const stepId = num(r.stepId);
    const sqlResult = rec(r.sqlResult);
    const python = rec(r.pythonResult);
    const chart = rec(r.chartSpec);
    const reconcile = rec(r.reconcile);
    const probe = rec(r.emptyResultProbe);
    const metricRepair = rec(r.metricRepair);
    // The statement that ran: the executed query the step points to, else its last `answer` query, else the tool call
    const byId = typeof r.queryId === 'string' ? executed.find((q) => q.id === r.queryId) : undefined;
    const answers = executed.filter((q) => q.stepId === stepId && q.kind === 'answer' && !q.subQuestionId);
    const call = [...tracked].reverse().find((t) => t.name === 'query_database' && t.stepId === stepId);
    const ran = text(byId?.sql) ?? text(answers[answers.length - 1]?.sql) ?? text(rec(call?.args)?.sql);
    const columns = recs(r.columns).filter((c) => typeof c.name === 'string');
    const recorded = (kind: DiagnosticSqlError['kind'], attempt: DiagnosticSqlError['attempt']) =>
      stepErrors(errors, r, kind).filter((e) => e.attempt === attempt);
    return {
      stepId,
      description: text(r.description) ?? text(planSteps.get(stepId ?? NaN)?.description),
      strategy: str(r.strategy),
      sql: {
        executed: ran,
        original: text(r.originalSql),
        repaired: text(r.repairedSql),
        reconcile: text(reconcile?.sql),
      },
      repaired: r.repaired === true,
      repairSuggestions: strings(r.repairSuggestions),
      failedStage: str(r.failedStage),
      error: text(r.error),
      // The recorded entry is an SQL error: a step can also end with another one (no statement, Python)
      errorInfo: infoOf(errors, errors.warehouse, text(r.error), text(r.error)?.startsWith('SQL Error: ') ? recorded('answer', 'final') : []),
      firstErrorInfo: firstErrorOf(errors, r),
      rowCount: num(sqlResult?.rowCount),
      columns: columns.length
        ? columns.map((c) => ({ name: c.name as string, label: str(c.label), type: str(c.type) }))
        : strings(sqlResult?.columns).map((name) => ({ name, label: null, type: null })),
      truncated: bool(sqlResult?.truncated),
      rowCap: num(sqlResult?.rowCap),
      executedAt: str(r.executedAt),
      queryId: str(r.queryId),
      python: python ? { stdoutChars: (str(python.stdout) ?? '').length, charts: list(python.charts).length } : null,
      chart: chart ? { type: str(chart.type), alternatives: strings(chart.alternatives) } : null,
      chartCaveats: strings(r.chartCaveats),
      reconcile: reconcile
        ? {
            columns: strings(reconcile.columns),
            returnedRow: Array.isArray(reconcile.row),
            error: text(reconcile.error),
            errorInfo: infoOf(errors, errors.warehouse, text(reconcile.error), recorded('reconcile', 'final')),
          }
        : null,
      emptyResultProbe: probe
        ? {
            outcome: str(probe.outcome),
            filters: num(probe.filters),
            unmatched: strings(probe.unmatched),
            repaired: bool(probe.repaired),
            unparsed: num(probe.unparsed),
            overCap: num(probe.overCap),
            probeErrors: strings(probe.probeErrors),
            reason: text(probe.reason),
            changes: recs(probe.changes).map((c) => ({ column: str(c.column), operator: str(c.operator) })),
            originalSql: text(probe.originalSql),
            repairedSql: text(probe.repairedSql),
            probeMs: num(probe.probeMs),
          }
        : null,
      metricRepair: metricRepair ? { metrics: strings(metricRepair.metrics), outcome: str(metricRepair.outcome) } : null,
      ...sourceKeyOf(r),
      ...(typeof r.partOf === 'number' ? { partOf: r.partOf } : {}),
      ...(rec(r.combine) ? { combine: buildCombine(r.combine) } : {}),
    };
  });
}

function buildEvidence(value: unknown): NonNullable<DiagnosticBundle['checks']['evidence']> | null {
  const e = rec(value);
  if (!e) return null;
  const verified = rec(e.verifiedQuery);
  return {
    source: str(e.source),
    datasets: strings(e.datasets),
    columns: strings(e.columns),
    joins: recs(e.joins).map((j) => ({ relationship: str(j.relationship), from: str(j.from), to: str(j.to), on: text(j.on) })),
    metrics: recs(e.metrics)
      .filter((m) => typeof m.name === 'string')
      .map((m) => ({ name: m.name as string, usage: str(m.usage), fingerprint: str(m.fingerprint), expression: text(m.expression) })),
    filters: recs(e.filters).map((f) => ({
      column: str(f.column),
      operator: str(f.operator),
      value: str(f.value),
      resolvedFrom: str(f.resolvedFrom),
    })),
    timeWindow: text(e.timeWindow),
    grain: text(e.grain),
    concepts: recs(e.concepts)
      .filter((c) => typeof c.name === 'string')
      .map((c) => ({ name: c.name as string, rulesApplied: list(c.rulesApplied).length })),
    mappings: recs(e.mappings).map((m) => ({ concept: str(m.concept), dataset: str(m.dataset), fields: strings(m.fields) })),
    queries: recs(e.queries).map((q) => ({
      queryId: str(q.queryId),
      engine: str(q.engine),
      ...sourceKeyOf(q),
      rowCount: num(q.rowCount),
      truncated: bool(q.truncated),
      executedAt: str(q.executedAt),
    })),
    verifiedQuery: verified ? { id: str(verified.id), verifiedAt: str(verified.verifiedAt) } : null,
    checks: checkList(e.checks),
    caveats: strings(e.caveats),
  };
}

function buildChecks(meta: Rec, routing: Rec | null): DiagnosticBundle['checks'] {
  const v = rec(meta.verificationReport);
  const coverage = rec(routing?.conceptCoverage);
  const retried = rec(coverage?.retried);
  const date = rec(routing?.ambiguousDate);
  const measures = rec(routing?.competingMeasures);
  const requirements = rec(meta.requirements);
  const answerCheck = rec(meta.answerCheck);
  const conformance = rec(rec(meta.guards)?.metricConformance);
  const sourceChanges = rec(rec(meta.guards)?.sourceChanges);
  const datasetsOnly = rec(rec(meta.guards)?.datasetsOnly);
  const period = rec(meta.periodCoverage);
  const ends = (from: unknown, to: unknown) => (str(from) || str(to) ? text(`${str(from) ?? '...'} to ${str(to) ?? '...'}`) : null);
  const lineage = rec(meta.dataLineage);
  return {
    verification: v
      ? {
          status: str(v.status) ?? (typeof v.passed === 'boolean' ? (v.passed ? 'passed' : 'failed') : null),
          passed: bool(v.passed),
          checks: recs(v.checks)
            .filter((c) => typeof c.name === 'string')
            .map((c) => ({
              name: c.name as string,
              passed: bool(c.passed),
              outcome: str(c.outcome),
              source: str(c.source),
              stepId: num(c.stepId),
              message: text(c.message),
            })),
        }
      : null,
    guards: {
      conceptCoverage: coverage
        ? {
            checked: bool(coverage.checked),
            missing: strings(coverage.missing),
            noDataYet: strings(coverage.noDataYet),
            unresolved: num(coverage.unresolved),
            reclassified: num(coverage.reclassified),
            retried: retried ? { phrases: num(retried.phrases), recovered: num(retried.recovered), failed: retried.failed === true } : null,
          }
        : null,
      ambiguousDate: date
        ? {
            checked: bool(date.checked),
            skippedReason: str(date.skippedReason),
            timeIntent: bool(date.timeIntent),
            candidates: strings(date.candidates),
            joinAlternatives: strings(date.joinAlternatives),
            resolvedBy: str(date.resolvedBy),
            resolvedTo: strings(date.resolvedTo),
            clarified: bool(date.clarified),
          }
        : null,
      ...(measures
        ? {
            competingMeasures: {
              checked: bool(measures.checked),
              reason: str(measures.reason),
              phrases: num(measures.phrases),
              candidates: recs(measures.candidates).flatMap((c) => (typeof c.dataset === 'string' && typeof c.field === 'string' ? [`${c.dataset}.${c.field}`] : [])),
              resolvedBy: str(measures.resolvedBy),
              resolvedTo: strings(measures.resolvedTo),
              clarified: bool(measures.clarified),
              assumed: str(measures.assumed),
            },
          }
        : {}),
      requirements: requirements
        ? {
            extracted: num(requirements.extracted),
            dropped: num(requirements.dropped),
            sentBack: bool(requirements.sentBack),
            checked: recs(requirements.checked).map((c) => ({
              kind: str(c.kind),
              phrase: text(c.phrase),
              value: text(c.value),
              outcome: str(c.outcome),
            })),
          }
        : null,
      answerNumbers: answerCheck
        ? { outcome: str(answerCheck.outcome), cited: num(answerCheck.cited), supported: num(answerCheck.supported) }
        : null,
      metricConformance: conformance
        ? {
            checked: bool(conformance.checked),
            verbatim: num(conformance.verbatim),
            adapted: strings(conformance.adapted),
            reason: text(conformance.reason),
            repairRequested: strings(conformance.repairRequested),
          }
        : null,
      ...(sourceChanges
        ? {
            sourceChanges: {
              checked: bool(sourceChanges.checked),
              matched: strings(sourceChanges.matched),
              findingCodes: strings(sourceChanges.findingCodes),
              runId: str(sourceChanges.runId),
              ageHours: num(sourceChanges.ageHours),
              reason: str(sourceChanges.reason),
            },
          }
        : {}),
      ...(datasetsOnly
        ? {
            datasetsOnly: {
              checked: bool(datasetsOnly.checked),
              statements: num(datasetsOnly.statements),
              refusedStatements: num(datasetsOnly.refusedStatements),
              inconclusive: num(datasetsOnly.inconclusive),
            },
          }
        : {}),
      ...(period
        ? {
            periodCoverage: {
              overlap: str(period.overlap),
              reason: str(period.reason),
              filters: recs(period.filters).map((f) => ({
                dataset: str(f.dataset),
                field: str(f.field),
                subQuestionId: str(f.subQuestionId),
                overlap: str(f.overlap),
                reason: str(f.reason),
                ...(f.assumed === true ? { assumed: true } : {}),
                requested: ends(rec(f.requested)?.from, rec(f.requested)?.to),
                covered: ends(rec(f.covered)?.min, rec(f.covered)?.max),
              })),
            },
          }
        : {}),
      fanOut: recs(meta.fanOut).map((f) => ({
        stepId: num(f.stepId),
        classification: str(f.classification),
        measureDatasets: strings(f.measureDatasets),
        reasons: strings(f.reasons),
      })),
    },
    evidence: buildEvidence(meta.evidence),
    dataLineage: lineage
      ? {
          source: str(lineage.source),
          datasets: strings(lineage.datasets),
          joins: recs(lineage.joins).map((j) => ({ from: str(j.from), to: str(j.to), on: text(j.on) })),
          timeWindow: text(lineage.timeWindow),
          filters: strings(lineage.filters),
          grain: text(lineage.grain),
          rowCount: num(lineage.rowCount),
        }
      : null,
    caveats: strings(meta.caveats),
  };
}

function buildResearch(research: Rec | null): DiagnosticBundle['research'] {
  if (!research) return null;
  const brief = rec(research.brief);
  const report = rec(research.report);
  const located = new Map<string, Rec>();
  for (const l of recs(research.located)) if (typeof l.subQuestionId === 'string') located.set(l.subQuestionId, l);
  const findings = new Map<string, Rec>();
  for (const f of recs(report?.findings)) if (typeof f.subQuestionId === 'string') findings.set(f.subQuestionId, f);
  const corroboration = new Map<string, Rec>();
  for (const c of recs(research.corroboration)) if (typeof c.subQuestionId === 'string') corroboration.set(c.subQuestionId, c);
  const dropped = new Map<string, Rec>();
  for (const d of recs(research.droppedSubQuestions)) if (typeof d.subQuestionId === 'string') dropped.set(d.subQuestionId, d);

  const investigations = new Map<string, Rec>();
  for (const s of recs(research.subQuestions)) {
    const investigation = rec(s.investigation);
    if (typeof s.subQuestionId === 'string' && investigation) investigations.set(s.subQuestionId, investigation);
  }

  // The brief's sub-questions, then any id only the later stages know (added by a reflection)
  const subQuestions = new Map<string, Rec>();
  for (const s of recs(brief?.subQuestions)) if (typeof s.id === 'string') subQuestions.set(s.id, s);
  for (const id of [...located.keys(), ...findings.keys(), ...corroboration.keys(), ...dropped.keys(), ...investigations.keys()]) {
    if (!subQuestions.has(id)) subQuestions.set(id, { id });
  }

  const corroborationCheck = (value: unknown) => {
    const c = rec(value);
    return c ? { outcome: str(c.outcome), detail: text(c.detail) } : null;
  };

  const answerCheck = rec(report?.answerCheck);
  const slots = rec(report?.slots);
  const briefDropped = rec(brief?.dropped);
  return {
    scopeOutcome: str(research.scopeOutcome),
    clarificationResolved: str(rec(research.scope)?.clarificationResolved),
    periodDropped: rec(research.scope)?.periodDropped === true,
    periodSource: str(rec(research.brief)?.periodSource),
    brief: brief
      ? {
          interpretation: text(brief.interpretation),
          population: text(brief.population),
          timeScope: text(brief.timeScope),
          concepts: recs(brief.concepts)
            .filter((c) => typeof c.name === 'string')
            .map((c) => ({ name: c.name as string, role: str(c.role), status: str(c.status), source: str(c.source) })),
          noData: strings(brief.noData),
          assumptions: strings(brief.assumptions),
          alternatives: recs(brief.alternatives)
            .filter((a) => typeof a.label === 'string' && typeof a.interpretation === 'string')
            .map((a) => ({ label: a.label as string, interpretation: a.interpretation as string })),
          dropped: { concepts: num(briefDropped?.concepts), subQuestions: num(briefDropped?.subQuestions) },
          toolCalls: num(brief.toolCalls),
        }
      : null,
    subQuestions: [...subQuestions.values()].map((s) => {
      const id = s.id as string;
      const l = located.get(id);
      const f = findings.get(id);
      const c = corroboration.get(id);
      const d = dropped.get(id);
      const i = investigations.get(id);
      const notAnswerable = rec(l?.notAnswerable);
      return {
        id,
        text: text(s.text),
        purpose: text(s.purpose),
        dependsOn: strings(s.dependsOn),
        concepts: strings(s.concepts).length ? strings(s.concepts) : strings(l?.concepts),
        located: l
          ? {
              datasets: strings(l.datasets),
              metrics: strings(l.metrics),
              joinStatus: str(l.joinStatus),
              warnings: strings(l.warnings),
              notAnswerable: notAnswerable ? { reason: str(notAnswerable.reason), detail: text(notAnswerable.detail) } : null,
            }
          : null,
        decisions: copyDecisions(l?.decisions),
        finding: f
          ? {
              id: str(f.id),
              status: str(f.status),
              reason: text(f.reason),
              primary: bool(f.primary),
              statement: text(f.statement),
              columns: strings(f.columns),
              rowCount: num(f.rowCount),
              truncated: bool(f.truncated),
              checks: checkList(rec(f.evidence)?.checks),
            }
          : null,
        corroboration: c
          ? { status: str(c.status), totalCheck: corroborationCheck(c.totalCheck), secondRoute: corroborationCheck(c.secondRoute) }
          : null,
        dropped: d ? { reason: text(d.reason) } : null,
        ...(i
          ? {
              investigation: {
                mode: str(i.mode),
                toolCalls: num(i.toolCalls),
                retrieves: num(i.retrieves),
                probes: num(i.probes),
                submits: num(i.submits),
                rejected: strings(recs(i.rejected).map((r) => r.code)),
                fallback: str(i.fallback),
                crossSource: str(i.crossSource),
              },
            }
          : {}),
      };
    }),
    reflections: recs(research.reflections).map((r) => ({
      afterSubQuestionIds: strings(r.afterSubQuestionIds),
      decision: str(r.decision),
      reason: text(r.reason),
      added: strings(r.added),
      dropped: strings(r.dropped),
      refused: strings(r.refused),
      fallback: r.fallback === true,
    })),
    limits: numbers(research.limits),
    budget: scalars(research.budget),
    report: report
      ? {
          stoppedBy: str(report.stoppedBy),
          writer: str(report.writer),
          totals: scalars(report.totals),
          slots: { placed: num(slots?.placed), unknown: num(slots?.unknown) },
          answerCheck: answerCheck
            ? { outcome: str(answerCheck.outcome), cited: num(answerCheck.cited), supported: num(answerCheck.supported) }
            : null,
          unanswered: recs(report.unanswered)
            .filter((u) => typeof u.what === 'string')
            .map((u) => ({ what: u.what as string, reason: text(u.reason) })),
          assumptions: strings(report.assumptions),
          outsideContext: text(report.outsideContext),
        }
      : null,
  };
}

/**
 * The `source` of a dataset in a bundle: its table. A query dataset has none
 * (#674), and metadata written before that could hold its query there: a
 * bundle never does, at any level.
 */
function tableSource(value: unknown): string | null {
  const source = str(value);
  return source && isQueryDataset({ source }) ? null : source;
}
