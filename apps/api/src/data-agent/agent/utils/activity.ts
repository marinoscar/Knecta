/**
 * Live activity of the Data Agent (DA5.1, #471; docs/specs/DATA_AGENT.md
 * "Activity events"). One stream event, `activity`, says what the agent is
 * doing at every moment: what grounding found, when a model call was sent,
 * when its first fragment arrived, which fields of a structured reply are
 * complete, when a call is slow, retried or timed out.
 *
 * Privacy rules (AGENTS.md, Data Agent rules):
 * - `kind` is a closed list: the web renders no free text from the server
 *   except `llm_thinking.text` (a provider's reasoning summary) and
 *   `llm_field.summary`, which is built here in code from the parsed field:
 *   enum values, names and counts, never a fragment, a field value or SQL
 *   text (SQL is `{ lines }`).
 * - Nothing here is logged. Callers log ids, phase, kind, counts and timings.
 */

export const ACTIVITY_KINDS = [
  'context_read',
  'datasets_found',
  'joins_resolved',
  'examples_matched',
  'llm_sent',
  'llm_first_token',
  'llm_thinking',
  'llm_field',
  'llm_slow',
  'llm_retry',
  'llm_timeout',
  // Deep research (DATA_AGENT_RESEARCH.md section 5)
  'concept_lookup',
  'data_located',
  'combine_started',
  'corroboration_checked',
  // Investigation loop of a sub-question (#859, section 11)
  'retrieve_done',
  'probe_done',
  'submit_checked',
] as const;

export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export interface ActivityEvent {
  type: 'activity';
  phase: string;
  kind: ActivityKind;
  detail: Record<string, unknown>;
  /** Milliseconds since the run started. */
  atMs: number;
  /** Set on every activity event emitted inside a research sub-run. */
  subQuestionId?: string;
}

/** What a run's activity and model calls are configured with (from `dataAgent.activity` and `dataAgent.llm`). */
export interface ActivityOptions {
  /** `dataAgent.activity.enabled`: off, no activity event is emitted and no call is streamed. */
  enabled: boolean;
  /** Start of the run (ms epoch); `atMs` is measured from it. */
  startedAt: number;
  /** `dataAgent.activity.slowCallSeconds` in ms: the watchdog's period. */
  slowCallMs: number;
  /** `dataAgent.llm.callTimeoutSeconds` in ms: time without a fragment; 0 = no limit. */
  callTimeoutMs: number;
  /** `dataAgent.llm.callMaxSeconds` in ms (DA6.2, #846): total time of one attempt; 0 = no limit. */
  callMaxMs: number;
  /** `dataAgent.llm.degenerateOutputChars` (DA6.2): consecutive blank characters of a streamed reply that stop the attempt; 0 = off. */
  degenerateOutputChars: number;
  /**
   * Retries of a model call made by the tracer (`llm.maxRetries`). 0 leaves
   * retries to the provider client, as before DA5.1; the agent service sets
   * the client's retries to 0 and this to `llm.maxRetries` so each retry is
   * visible and the total attempts are unchanged.
   */
  maxRetries: number;
  /** `dataAgent.activity.reasoningSummary.enabled`: keep reasoning summary fragments (llm_thinking, trace row). */
  reasoningSummary: boolean;
  /** Base backoff before a retry (doubles per retry). Default 1000 ms. */
  retryBackoffMs?: number;
}

/** Activity off, no time limit, no tracer retries: the tracer behaves exactly as before DA5.1. */
export const ACTIVITY_OFF: ActivityOptions = {
  enabled: false,
  startedAt: 0,
  slowCallMs: 30_000,
  callTimeoutMs: 0,
  callMaxMs: 0,
  degenerateOutputChars: 0,
  maxRetries: 0,
  reasoningSummary: false,
};

// ─── Names and counts ───

/** A name an activity event may carry: identifier-like, at most 100 characters. Anything else is counted, not shown. */
const NAME_PATTERN = /^[\p{L}\p{N}_.\- ]{1,100}$/u;

/** At most 4 names, the number of others in `more`, and the total in `count`. */
export function namesSummary(values: unknown): { count: number; names: string[]; more: number } {
  const all = Array.isArray(values) ? [...new Set(values.filter((v): v is string => typeof v === 'string'))] : [];
  const names = all.filter((n) => NAME_PATTERN.test(n)).slice(0, 4);
  return { count: all.length, names, more: Math.max(0, all.length - names.length) };
}

/** `{ lines }` of an SQL text: the query itself is never sent in an activity event. */
export function sqlSummary(sql: unknown): { lines: number } | null {
  if (typeof sql !== 'string' || !sql.trim()) return null;
  return { lines: sql.trim().split(/\r?\n/).length };
}

// ─── llm_field summaries (section 3 of #471) ───

/** Fields whose value is a closed enum (or null), shown as the value. */
const ENUM_FIELDS: Record<string, ReadonlySet<string>> = {
  route: new Set(['conversational', 'clarify', 'simple', 'analytical', 'information', 'write_request']),
  complexity: new Set(['simple', 'analytical', 'conversational', 'information']),
  confidenceLevel: new Set(['high', 'medium', 'low']),
  followUpOf: new Set(['previous']),
  decision: new Set(['continue', 'add', 'drop', 'stop']),
  shouldClarify: new Set(['true', 'false']),
};

/** Fields that hold dataset names. */
const DATASET_FIELDS = new Set(['datasetsUsed', 'measureDatasets', 'datasets']);

/** Fields that hold SQL text. */
const SQL_FIELDS = new Set(['sql', 'fullSql', 'reconcileSql']);

/**
 * The `summary` of one completed top-level field of a structured reply, or
 * null when the field is not reported (free text such as `intent` or
 * `reason`). Built in code from the parsed value: an enum value, dataset
 * names (at most 4) with a count, a count, or `{ lines }` for SQL.
 */
export function summarizeField(field: string, value: unknown): unknown {
  const enumValues = ENUM_FIELDS[field];
  if (enumValues) {
    if (value === null) return null;
    const text = String(value);
    return enumValues.has(text) ? (typeof value === 'boolean' ? value : text) : null;
  }
  if (SQL_FIELDS.has(field)) return sqlSummary(value);
  if (DATASET_FIELDS.has(field)) return namesSummary(value);
  // The Router's simple-tier query (and the Validate repair's reply)
  if (field === 'query') {
    if (!value || typeof value !== 'object') return null;
    const q = value as Record<string, unknown>;
    const lines = sqlSummary(q.sql);
    return { ...(lines ?? { lines: 0 }), datasets: namesSummary(q.datasetsUsed) };
  }
  // The Planner's steps: count and the datasets they read
  if (field === 'steps') {
    if (!Array.isArray(value)) return null;
    const datasets = value.flatMap((s) => (s && typeof s === 'object' && Array.isArray((s as any).datasets) ? (s as any).datasets : []));
    return { count: value.length, datasets: namesSummary(datasets) };
  }
  // The SQL Builder's queries: count, lines per query, datasets
  if (field === 'queries') {
    if (!Array.isArray(value)) return null;
    const datasets = value.flatMap((q) => (q && typeof q === 'object' && Array.isArray((q as any).datasetsUsed) ? (q as any).datasetsUsed : []));
    return {
      count: value.length,
      lines: value.map((q) => (q && typeof q === 'object' ? sqlSummary((q as any).fullSql)?.lines ?? 0 : 0)),
      datasets: namesSummary(datasets),
    };
  }
  // Lists of anything else (ambiguities, filters, concepts, sub-questions, add, drop, ...): a count
  if (Array.isArray(value)) return { count: value.length };
  return null;
}

// ─── Incremental reader of the top-level fields of a JSON object ───

/**
 * Reads a JSON object as it arrives and reports each top-level field once its
 * value is complete. Only the top-level object is tracked; nested values are
 * parsed whole when they end. Text before the first `{` is ignored.
 */
export class TopLevelFieldReader {
  private text = '';
  private pos = 0;
  private started = false;
  private done = false;
  private depth = 0;
  private inString = false;
  private escape = false;
  /** Key of the value being read, and where the value starts. */
  private key: string | null = null;
  private keyStart = -1;
  private valueStart = -1;
  private expectingKey = true;

  /** Feeds more text; returns the fields completed by it, in order. */
  push(fragment: string): Array<{ field: string; value: unknown }> {
    if (this.done || !fragment) return [];
    this.text += fragment;
    const out: Array<{ field: string; value: unknown }> = [];
    for (; this.pos < this.text.length; this.pos++) {
      const c = this.text[this.pos];
      if (!this.started) {
        if (c === '{') {
          this.started = true;
          this.depth = 1;
          this.expectingKey = true;
        }
        continue;
      }
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (c === '\\') this.escape = true;
        else if (c === '"') {
          this.inString = false;
          if (this.depth === 1 && this.expectingKey && this.keyStart >= 0) {
            try {
              this.key = JSON.parse(this.text.slice(this.keyStart, this.pos + 1));
            } catch {
              this.key = null;
            }
            this.keyStart = -1;
          }
        }
        continue;
      }
      if (c === '"') {
        this.inString = true;
        if (this.depth === 1 && this.expectingKey) this.keyStart = this.pos;
        else if (this.depth === 1 && this.valueStart < 0) this.valueStart = this.pos;
        continue;
      }
      if (this.depth === 1 && c === ':' && this.expectingKey) {
        this.expectingKey = false;
        this.valueStart = -1;
        continue;
      }
      if (c === '{' || c === '[') {
        if (this.depth === 1 && !this.expectingKey && this.valueStart < 0) this.valueStart = this.pos;
        this.depth++;
        continue;
      }
      if (c === '}' || c === ']') {
        this.depth--;
        if (this.depth === 0) {
          this.finishValue(this.pos, out);
          this.done = true;
          break;
        }
        continue;
      }
      if (this.depth === 1 && c === ',') {
        this.finishValue(this.pos, out);
        this.expectingKey = true;
        continue;
      }
      if (this.depth === 1 && !this.expectingKey && this.valueStart < 0 && !/\s/.test(c)) this.valueStart = this.pos;
    }
    return out;
  }

  private finishValue(end: number, out: Array<{ field: string; value: unknown }>): void {
    if (this.key !== null && !this.expectingKey && this.valueStart >= 0) {
      try {
        out.push({ field: this.key, value: JSON.parse(this.text.slice(this.valueStart, end)) });
      } catch {
        // An unreadable value is not reported
      }
    }
    this.key = null;
    this.valueStart = -1;
  }
}

// ─── Fragments of a streamed chunk ───

/**
 * The JSON text of a structured reply in one streamed chunk: the tool call
 * arguments when the model answers through a tool, else the text content
 * (JSON-schema response format).
 */
export function structuredFragmentOf(chunk: any): string {
  const toolChunks = chunk?.tool_call_chunks;
  if (Array.isArray(toolChunks) && toolChunks.length > 0) {
    // One structured reply: the first tool call's arguments
    const first = toolChunks[0]?.index ?? 0;
    return toolChunks
      .filter((t: any) => (t?.index ?? 0) === first && typeof t?.args === 'string')
      .map((t: any) => t.args)
      .join('');
  }
  const content = chunk?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b: any) => (b?.type === 'text' || b?.type === 'output_text' ? b.text ?? '' : b?.type === 'input_json_delta' ? b.input ?? '' : ''))
      .join('');
  }
  return '';
}

/**
 * The reasoning summary text in one streamed chunk: OpenAI Responses API
 * summary deltas (`content` blocks of type `reasoning`) and Anthropic
 * summarized thinking (`thinking` blocks). Empty when there is none.
 */
export function reasoningFragmentOf(chunk: any): string {
  const content = chunk?.content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b: any) => {
      if (b?.type === 'reasoning' && typeof b.reasoning === 'string') return b.reasoning;
      if (b?.type === 'thinking' && typeof b.thinking === 'string') return b.thinking;
      return '';
    })
    .join('');
}

// ─── Time limit ───

/** What the step of each phase is called in the timeout message. */
const STEP_LABELS: Record<string, string> = {
  router: 'understanding the question',
  planner: 'planning the answer',
  validate: 'checking the query',
  sql_builder: 'writing the query',
  executor: 'running the analysis',
  verifier: 'checking the result',
  explainer: 'writing the answer',
  research_scope: 'scoping the research',
  research_reflect: 'reviewing the findings',
  research_investigate: 'investigating a sub-question',
  research_combine: 'combining the findings',
  research_report: 'writing the report',
  research_outside_context: 'looking for outside context',
};

export function stepLabel(phase: string): string {
  return STEP_LABELS[phase] ?? `the ${phase} step`;
}

/**
 * Why the tracer stopped a model request (DA6.2, #846): nothing arrived for
 * `callTimeoutSeconds` (`idle`), the request passed `callMaxSeconds`
 * (`total`), or the reply went on with blank characters only (`degenerate`).
 */
export type LlmStopKind = 'idle' | 'total' | 'degenerate';

/** The stop that ended a scope: `limitMs` is the time limit passed, 0 for `degenerate`. */
export interface LlmTimeoutFailure {
  phase: string;
  limitMs: number;
  kind: LlmStopKind;
}

/** Thrown when the last attempt of a model call was stopped (see `LlmStopKind`). */
export class LlmTimeoutError extends Error {
  readonly code = 'llm_timeout';
  constructor(
    readonly phase: string,
    readonly limitMs: number,
    readonly attempts: number,
    readonly kind: LlmStopKind = 'idle',
  ) {
    super(llmTimeoutMessage(phase, limitMs, kind));
    this.name = 'LlmTimeoutError';
  }
}

/** "The model did not reply within 120 s while understanding the question." */
export function llmTimeoutMessage(phase: string, limitMs: number, kind: LlmStopKind = 'idle'): string {
  if (kind === 'degenerate') return `The model stopped making progress while ${stepLabel(phase)}: its reply went on with blank text only.`;
  const seconds = Math.round(limitMs / 1000);
  return kind === 'total'
    ? `The model did not finish its reply within ${seconds} s while ${stepLabel(phase)}.`
    : `The model did not reply within ${seconds} s while ${stepLabel(phase)}.`;
}

/** Thrown when a structured reply was cut at the output-token limit twice (DA6.2): a partial reply is never used. */
export class LlmOutputLimitError extends Error {
  readonly code = 'llm_output_limit';
  constructor(readonly phase: string) {
    super(`The model's reply was cut at the output limit while ${stepLabel(phase)}.`);
    this.name = 'LlmOutputLimitError';
  }
}

export function isLlmTimeoutError(error: unknown): error is LlmTimeoutError {
  return error instanceof LlmTimeoutError || (error as { code?: unknown })?.code === 'llm_timeout';
}

/** An abort, by the shapes the provider clients and `@langchain/core` throw. */
export function isAbortError(error: unknown): boolean {
  const e = error as { name?: unknown; message?: unknown } | null | undefined;
  return (
    e?.name === 'AbortError' ||
    (typeof e?.message === 'string' && (e.message.startsWith('Cancel') || e.message.startsWith('AbortError')))
  );
}

/**
 * Whether the error of a call ends a node's own retries (DA6.2): the tracer
 * already retried what could be retried (a stop, a reply cut at the output
 * limit), or the run is ending (an abort, a research budget stop).
 */
export function endsNodeRetries(error: unknown): boolean {
  const name = (error as { name?: unknown } | null | undefined)?.name;
  return isLlmTimeoutError(error) || name === 'LlmOutputLimitError' || name === 'ResearchBudgetStopError' || isAbortError(error);
}

const STATUS_NO_RETRY = new Set([400, 401, 402, 403, 404, 405, 406, 407, 409]);

/**
 * Whether a failed model request is worth another attempt: the same rules as
 * the provider clients' own retry (`@langchain/core` AsyncCaller): not on an
 * abort, a client error (4xx except 408 and 429) or an exhausted quota. Never
 * on a stop of the tracer itself (DA6.2).
 */
export function isRetryableLlmError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return true;
  const e = error as Record<string, any>;
  if (endsNodeRetries(error) || e.code === 'ECONNABORTED') return false;
  // A model server of one's own says so itself (`ModelServerError`, #1389)
  if (typeof e.retryable === 'boolean') return e.retryable;
  const status = typeof e.response?.status === 'number' ? e.response.status : typeof e.status === 'number' ? e.status : undefined;
  if (status !== undefined && STATUS_NO_RETRY.has(status)) return false;
  if (e.error?.code === 'insufficient_quota' || e.name === 'InsufficientQuotaError') return false;
  return true;
}

// ─── Stored activity (`metadata.activity`) ───

export const MAX_STORED_ACTIVITY = 200;

/**
 * Collects the activity events of one answer for `metadata.activity`: the
 * same objects, `llm_thinking` reduced to the last text per call, at most
 * 200 entries (the first ones are kept, and the last `llm_timeout` or error
 * notice is never dropped).
 */
export class ActivityRecorder {
  private readonly events: ActivityEvent[] = [];

  add(event: ActivityEvent): void {
    if (event.kind === 'llm_thinking') {
      const callIndex = event.detail.callIndex;
      const i = this.events.findIndex(
        (e) => e.kind === 'llm_thinking' && e.detail.callIndex === callIndex && e.subQuestionId === event.subQuestionId,
      );
      if (i >= 0) {
        this.events[i] = event;
        return;
      }
    }
    this.events.push(event);
  }

  /** Wraps an emit function: every `activity` event it sends is also recorded. */
  wrap<T extends { type: string }>(emit: (event: T) => void): (event: T) => void {
    return (event) => {
      if (event.type === 'activity') this.add(event as unknown as ActivityEvent);
      emit(event);
    };
  }

  /** `list()` of a run that goes on: its last event is always there, since it says what the run does now. */
  latest(): ActivityEvent[] {
    if (this.events.length <= MAX_STORED_ACTIVITY) return [...this.events];
    return [...this.events.slice(0, MAX_STORED_ACTIVITY - 1), this.events[this.events.length - 1]];
  }

  list(): ActivityEvent[] {
    if (this.events.length <= MAX_STORED_ACTIVITY) return [...this.events];
    const last = this.events[this.events.length - 1];
    const keepLast = last.kind === 'llm_timeout' || last.kind === 'llm_retry';
    return keepLast
      ? [...this.events.slice(0, MAX_STORED_ACTIVITY - 1), last]
      : this.events.slice(0, MAX_STORED_ACTIVITY);
  }
}

/** An emit function for `activity` events of one run (no-op when activity is off). */
export function createActivityEmitter(
  emit: (event: ActivityEvent) => void,
  options: Pick<ActivityOptions, 'enabled' | 'startedAt'>,
): (phase: string, kind: ActivityKind, detail: Record<string, unknown>) => void {
  return (phase, kind, detail) => {
    if (!options.enabled) return;
    emit({ type: 'activity', phase, kind, detail, atMs: Math.max(0, Date.now() - options.startedAt) });
  };
}
