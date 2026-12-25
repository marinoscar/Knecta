// The progress feed of an answer (DA4.23, #357): the steps the stream says ran,
// in plain language, timed from the arrival of their events. Pure functions,
// so the feed and the research progress view (#349) read the same steps.
//
// The activity line (DA5.2, #472) reads the same feed: `activity` is the
// ordered log of what the agent did (from the `activity` events of DA5.1 and
// the phase, step and research events), `current` is what the line names now.
import type { DataAgentActivityRecord, DataAgentStreamEvent, LlmRetryReason, LlmStopKind, ResearchBudgetSnapshot } from '../../types';
import { livePartsOf, type PartRead } from './answerSources';
import { investigationStep } from './investigation';

/**
 * Plain-language step of each phase key. Phases that share a label are one
 * step (router and planner both read the question; the legacy navigator found
 * the data like grounding does). A phase not listed here is not shown.
 */
export const PROGRESS_STEP_LABELS: Record<string, string> = {
  router: 'Understanding the question',
  planner: 'Understanding the question',
  grounding: 'Finding the data',
  // Runs stored before DA2.7
  navigator: 'Finding the data',
  sql_builder: 'Writing the query',
  // Fast path checks of the query before it runs (DA2.13)
  validate: 'Writing the query',
  executor: 'Running the query',
  verifier: 'Checking the result',
  explainer: 'Writing the answer',
  // Deep research stages outside a sub-run (docs/specs/DATA_AGENT_RESEARCH.md §9)
  research_scope: 'Exploring the business concepts',
  research_investigate: 'Investigating',
  research_reflect: 'Reviewing the findings so far',
  research_investigate: 'Investigating',
  research_corroborate: 'Cross-checking the findings',
  research_report: 'Writing the report',
};

export type ProgressStepStatus = 'running' | 'done' | 'failed';

export interface ProgressStep {
  /** The label for a phase step, `sq:<id>` for a research sub-question. */
  key: string;
  label: string;
  /** A second line: the sub-question's place and outcome. */
  detail?: string;
  status: ProgressStepStatus;
  /** Time spent in finished segments, in ms; null when the events carry no times. */
  elapsedMs: number | null;
  /** Arrival time of the running segment's start event. */
  runningSince?: number;
}

export interface ProgressFeed {
  steps: ProgressStep[];
  /** The activity log, in display order (a sub-question's rows right under it). */
  activity: ActivityEntry[];
  /** What the line names now; null before the first entry. */
  current: ActivityEntry | null;
  /** Counts, tones and research state of the line. */
  line: ActivityLineState;
  /** First event's arrival, for the total when the message has no duration. */
  startedAt?: number;
  /** Arrival of `message_complete` or `message_error`. */
  endedAt?: number;
  /** `research_stopped`: the run stopped at a cap or "Answer now". */
  stoppedMessage?: string;
}

const FINDING_DETAIL: Record<string, string> = {
  confirmed: 'Finding ready',
  inconclusive: 'Finding ready, not confirmed',
  not_answerable: 'Could not be answered',
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Builds the feed's steps from the stream events of one answer. */
export function buildProgressFeed(events: DataAgentStreamEvent[], options: ActivityOptions = {}): ProgressFeed {
  const steps: ProgressStep[] = [];
  const byKey = new Map<string, ProgressStep>();
  const activity = buildActivity(events, options);
  const feed: ProgressFeed = { steps, activity: activity.entries, current: activity.current, line: activity.line };

  const get = (key: string, label: string): ProgressStep => {
    let step = byKey.get(key);
    if (!step) {
      step = { key, label, status: 'running', elapsedMs: null };
      byKey.set(key, step);
      steps.push(step);
    }
    return step;
  };
  const start = (step: ProgressStep, at: number | undefined) => {
    step.status = 'running';
    step.runningSince = at;
  };
  const finish = (step: ProgressStep, at: number | undefined, status: ProgressStepStatus = 'done') => {
    if (step.status === 'running' && step.runningSince !== undefined && at !== undefined) {
      step.elapsedMs = (step.elapsedMs ?? 0) + Math.max(0, at - step.runningSince);
    }
    step.status = status;
    step.runningSince = undefined;
  };

  for (const e of events) {
    const at = e.receivedAt;
    if (feed.startedAt === undefined && at !== undefined) feed.startedAt = at;

    switch (e.type) {
      case 'phase_start':
      case 'phase_complete': {
        // A sub-run's phases belong to its sub-question's step
        if (!e.phase || e.subQuestionId) break;
        const label = PROGRESS_STEP_LABELS[e.phase];
        if (!label) break;
        const isNew = !byKey.has(label);
        const step = get(label, label);
        if (e.type === 'phase_start') {
          if (isNew || step.status !== 'running') start(step, at);
        } else if (isNew) {
          // Completed with no start seen: shown as done, untimed
          step.status = 'done';
        } else {
          finish(step, at);
        }
        break;
      }
      case 'sub_question_start': {
        if (!e.subQuestionId) break;
        const step = get(`sq:${e.subQuestionId}`, e.text?.trim() || 'Investigating a sub-question');
        if (e.index && e.total) step.detail = `Question ${e.index} of ${e.total}`;
        start(step, at);
        break;
      }
      case 'sub_question_complete': {
        if (!e.subQuestionId) break;
        const key = `sq:${e.subQuestionId}`;
        const isNew = !byKey.has(key);
        const step = get(key, isNew ? 'Investigating a sub-question' : byKey.get(key)!.label);
        finish(step, at);
        // The server's own duration wins over arrival times
        if (typeof e.durationMs === 'number') step.elapsedMs = e.durationMs;
        const outcome = FINDING_DETAIL[e.status ?? ''] ?? 'Finished';
        step.detail = typeof e.queries === 'number' && e.queries > 0 ? `${outcome} · ${plural(e.queries, 'query')}` : outcome;
        break;
      }
      case 'research_stopped':
        feed.stoppedMessage = e.message || 'The research stopped early.';
        break;
      case 'message_complete':
        feed.endedAt = at;
        for (const s of steps) if (s.status === 'running') finish(s, at);
        break;
      case 'message_error':
        feed.endedAt = at;
        for (const s of steps) if (s.status === 'running') finish(s, at, 'failed');
        break;
      default:
        break;
    }
  }
  return feed;
}

/** Time spent in a step so far: its finished segments plus the running one. */
export function stepElapsedMs(step: ProgressStep, now: number): number | null {
  if (step.status === 'running' && step.runningSince !== undefined) {
    return (step.elapsedMs ?? 0) + Math.max(0, now - step.runningSince);
  }
  return step.elapsedMs;
}

/** "0.4 s", "6.9 s", "12 s", "2 min 10 s". */
export function formatStepDuration(ms: number): string {
  if (ms < 100) return '< 0.1 s';
  if (ms < 10_000) return `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

/** Elapsed seconds of a running step: whole seconds, so it ticks once a second. */
export function formatRunningSeconds(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds} s` : formatStepDuration(seconds * 1000);
}

/** The collapsed line: "Answered in 6.9 s, 5 steps". */
export function summarizeFeed(
  feed: ProgressFeed,
  outcome: 'answered' | 'failed' | 'clarification' | 'stopped',
  totalMs: number | null,
): string {
  const count = plural(feed.steps.length, 'step');
  const time = totalMs !== null ? formatStepDuration(totalMs) : null;
  switch (outcome) {
    case 'failed':
      return time ? `Stopped after ${time}, ${count}` : `Stopped, ${count}`;
    case 'clarification':
      return time ? `Asked for clarification after ${time}, ${count}` : `Asked for clarification, ${count}`;
    case 'stopped':
      return time ? `Ended after ${time}, ${count}` : `Ended, ${count}`;
    default:
      return time ? `Answered in ${time}, ${count}` : `Answered, ${count}`;
  }
}

// ─── The activity line and its log (DA5.2, #472) ───

export type ActivityTone = 'normal' | 'warning' | 'error';

export interface ActivityEntry {
  /** Stable key. */
  id: string;
  /** Milliseconds since the run started. */
  atMs: number;
  /** "Model is writing the query" */
  main: string;
  /** "14 lines so far" */
  detail?: string;
  tone: ActivityTone;
  status: 'running' | 'done';
  /** A Deep research sub-question: its own steps follow it in the log, indented. */
  group?: boolean;
  /** The sub-question row this entry sits under. */
  parentId?: string;
}

export interface ResearchLineState {
  /** Sub-questions running now, in start order. */
  running: Array<{ id: string; text: string }>;
  /** Sub-questions finished. */
  done: number;
  /** Sub-questions planned, once the stream has said it. */
  total: number | null;
  /** Sub-questions started. */
  started: number;
  queries: number;
  maxQueries: number | null;
  costUsd: number | null;
  budgetUsd: number | null;
}

export interface ActivityLineState {
  /** An `activity` event arrived (else the log is the phase steps). */
  hasActivity: boolean;
  /** Entries of the log that are not sub-question rows. */
  steps: number;
  /** Model calls the stream reported. */
  modelCalls: number;
  /** The current model call has sent nothing for a while or is being asked again. */
  slow: boolean;
  /** `message_error`: its message. */
  error: string | null;
  /** Start of the run on the client's clock: the first arrival, or earlier by an activity event's `atMs`. */
  startedAt?: number;
  /** `message_complete` or `message_error` arrived. */
  ended: boolean;
  /** Span of the run from the events alone, in ms; null while unknown. */
  spanMs: number | null;
  /** A Deep research run: the sub-questions and the budget. */
  research: ResearchLineState | null;
}

export interface ActivityOptions {
  /**
   * The answer has ended (a finished message rebuilt from `metadata.activity`,
   * which carries no `message_complete`): every row is done.
   */
  ended?: boolean;
  /** Text of each sub-question by id, for a log rebuilt without `sub_question_start` events. */
  subQuestionText?: Record<string, string>;
  /** The name of a connection by its source key, in an answer over several (#649). */
  connectionName?: (key: string) => string;
}

/** Turns the stored `metadata.activity` of a finished answer back into stream events. */
export function activityEventsFromMetadata(records: DataAgentActivityRecord[] | null | undefined): DataAgentStreamEvent[] {
  if (!Array.isArray(records)) return [];
  return records
    .filter((r) => r && typeof r.kind === 'string')
    .map((r) => ({ ...r, type: 'activity' as const, detail: r.detail ?? {}, subQuestionId: r.subQuestionId ?? null }));
}

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const count = (v: number, word: string, many = `${word}s`): string => `${v.toLocaleString('en-US')} ${v === 1 ? word : many}`;
const seconds = (ms: number | null): string => (ms === null ? '' : `${Math.max(0, Math.round(ms / 1000))} s`);
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Why the model is asked again (`llm_retry.reason`, #846); an unknown reason is left out. */
const RETRY_TEXT: Record<LlmRetryReason, string> = {
  timeout: 'the reply took too long',
  total_timeout: 'the reply took too long',
  degenerate_output: 'the model stopped making progress',
  output_limit: 'the reply was cut at the output limit',
  error: 'the request failed',
  invalid_output: 'the reply was not valid',
};

/** What a stopped call did (`llm_timeout.kind`, #846); an event without a kind is an idle one. */
const STOP_TEXT: Record<LlmStopKind, string> = {
  idle: 'The model did not reply',
  total: 'The model did not finish its reply',
  degenerate: 'The model stopped making progress',
};

/** What a routing or reflection decision means, in words; an unknown value is shown as it is. */
const DECISION_TEXT: Record<string, string> = {
  simple: 'one query answers this',
  analytical: 'this needs a plan of several steps',
  clarify: 'it needs to ask you something first',
  clarification: 'it needs to ask you something first',
  cannot_answer: 'the data cannot answer this',
  conversational: 'no data is needed',
  information: 'a question about the data itself',
  write_request: 'it asks to change data, and data can only be read',
  continue: 'keep investigating',
  add: 'investigate further',
  drop: 'drop sub-questions that cannot help',
  stop: 'enough evidence to write the report',
};

const FINDING_WORDS: Record<string, string> = {
  confirmed: 'confirmed',
  inconclusive: 'inconclusive',
  not_answerable: 'could not be answered',
};

/** Names from an `llm_field` summary or a detail: an array, or `{ names, more, count }`. */
function namesText(value: unknown): string | null {
  let names: string[] = [];
  let more = 0;
  if (Array.isArray(value)) {
    names = value.filter((v): v is string => typeof v === 'string');
  } else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const list = Array.isArray(o.names) ? o.names : Array.isArray(o.datasets) ? o.datasets : Array.isArray(o.steps) ? o.steps : [];
    names = list.filter((v): v is string => typeof v === 'string');
    more = n(o.more) ?? Math.max(0, (n(o.count) ?? names.length) - names.length);
  } else if (typeof value === 'string') {
    return str(value);
  }
  if (names.length === 0) {
    const c = value && typeof value === 'object' ? n((value as Record<string, unknown>).count) : null;
    return c !== null ? count(c, 'dataset') : null;
  }
  const shown = names.slice(0, 4);
  more += names.length - shown.length;
  return more > 0 ? `${shown.join(', ')} +${more} more` : shown.join(', ');
}

function decisionText(summary: unknown): string | null {
  if (typeof summary === 'string') return DECISION_TEXT[summary] ?? oneLine(summary.replace(/_/g, ' '));
  if (summary && typeof summary === 'object') {
    const o = summary as Record<string, unknown>;
    const value = str(o.decision) ?? str(o.value) ?? str(o.route) ?? str(o.intent);
    const parts: string[] = [];
    if (value) parts.push(DECISION_TEXT[value] ?? value.replace(/_/g, ' '));
    const added = n(o.newSubQuestions) ?? n(o.added);
    if (added !== null && added > 0) parts.push(`${count(added, 'new sub-question')}`);
    return parts.length ? parts.join(' · ') : null;
  }
  return null;
}

/** Fields of a structured reply that hold SQL (`{ lines }`). `reconcileSql` has its own row. */
const SQL_FIELDS = new Set(['sql', 'fullSql']);
/** Fields that hold dataset names (`{ count, names, more }`). */
const DATASET_FIELDS = new Set(['datasetsUsed', 'measureDatasets', 'datasets']);
/** Enum fields that say what the model decided. */
const DECISION_FIELDS = new Set(['route', 'complexity', 'decision']);
/** Enum fields that add nothing to the line: the confidence, and a follow-up (already said by `context_read`). */
const SILENT_FIELDS = new Set(['confidenceLevel', 'followUpOf']);
/** Words for list fields that arrive as `{ count }`; folded into the call's one row. */
const COUNT_WORDS: Record<string, [string, string]> = {
  ambiguities: ['ambiguity', 'ambiguities'],
  clarificationQuestions: ['clarifying question', 'clarifying questions'],
  requiredConcepts: ['required concept', 'required concepts'],
  requirements: ['requirement', 'requirements'],
  metrics: ['metric', 'metrics'],
  dimensions: ['dimension', 'dimensions'],
  filters: ['filter', 'filters'],
  acceptanceChecks: ['acceptance check', 'acceptance checks'],
  expectedColumns: ['expected column', 'expected columns'],
  groupByColumns: ['grouping column', 'grouping columns'],
  relationshipsUsed: ['relationship', 'relationships'],
  assumptions: ['assumption', 'assumptions'],
  concepts: ['concept', 'concepts'],
  subQuestions: ['sub-question', 'sub-questions'],
  noData: ['concept without data', 'concepts without data'],
  alternatives: ['alternative', 'alternatives'],
};
/** What the call's one row says while no decision has arrived, per phase. */
const WORKING_TEXT: Record<string, string> = {
  router: 'Model is reading the question',
  planner: 'Model is planning the steps',
  sql_builder: 'Model is writing the query',
  validate: 'Model is fixing the query',
  verifier: 'Model is checking the result',
  explainer: 'Model is writing the answer',
  research_scope: 'Model is scoping the research',
  research_investigate: 'Model is investigating',
  research_reflect: 'Model is reviewing the findings',
  research_investigate: 'Model is investigating',
  research_corroborate: 'Model is cross-checking the findings',
  research_report: 'Model is writing the report',
};

const objectOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** "metrics" → "2 metrics"; an unknown list field is named from its key. Zero gives null. */
function countPart(field: string, c: number): string | null {
  if (c <= 0) return null;
  if (field === 'add') return `+${count(c, 'new sub-question')}`;
  if (field === 'drop') return `${count(c, 'sub-question')} dropped`;
  const words = COUNT_WORDS[field];
  if (words) return `${c.toLocaleString('en-US')} ${c === 1 ? words[0] : words[1]}`;
  const name = field.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return `${c.toLocaleString('en-US')} ${name}`;
}

/** "0.4 s", "12 s", "1 min 5 s": the log's time column. */
export function formatLogTime(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 10_000) return `${(Math.round(safe / 100) / 10).toFixed(1)} s`;
  const total = Math.round(safe / 1000);
  if (total < 60) return `${total} s`;
  return `${Math.floor(total / 60)} min ${total % 60} s`;
}

/** "$0.31" */
export function formatUsd(v: number): string {
  return `$${v.toFixed(2)}`;
}

function buildActivity(events: DataAgentStreamEvent[], options: ActivityOptions) {
  // Rows per lane: '' is the top level, a sub-question id its own rows
  const top: ActivityEntry[] = [];
  const children = new Map<string, ActivityEntry[]>();
  const byId = new Map<string, ActivityEntry>();
  /** Last row of each lane that is not a sub-question row. */
  const laneLast = new Map<string, ActivityEntry>();
  /** Phase rows that stand for a phase until its own activity arrives. */
  const placeholders = new Map<string, { entry: ActivityEntry; phase: string }>();
  const firstToken = new Set<string>();
  /** Per model call: the parts of its one "decided" row, in arrival order. */
  const callParts = new Map<string, { decision: string | null; parts: Map<string, string> }>();
  const sentKeys = new Set<string>();
  const groups = new Map<string, { entry: ActivityEntry; index: number | null; text: string; running: boolean }>();
  const conceptsSeen: string[] = [];
  let corroborated = 0;
  let findings = 0;
  let llmCallStarts = 0;
  let touched: ActivityEntry | null = null;
  let touchedKind: string | null = null;
  let touchedCall: string | null = null;
  let error: string | null = null;
  let startedAt: number | undefined;
  let endedAt: number | undefined;
  let lastAtMs = 0;
  let hasActivity = false;
  let isResearch = false;
  let total: number | null = null;
  let budget: ResearchBudgetSnapshot | null = null;
  let sqQueries = 0;
  let maxAtMs = 0;

  /** Per lane, the steps that only read an input of another one (#649). */
  const laneParts = new Map<string, Map<number, PartRead>>();
  const partsIn = (lane: string) => {
    let parts = laneParts.get(lane);
    if (!parts) {
      parts = livePartsOf(events, lane);
      laneParts.set(lane, parts);
    }
    return parts;
  };

  const laneOf = (e: DataAgentStreamEvent): string => (e.subQuestionId ? String(e.subQuestionId) : '');
  const atOf = (e: DataAgentStreamEvent): number => {
    const at = n(e.atMs) ?? (e.receivedAt !== undefined && startedAt !== undefined ? e.receivedAt - startedAt : null);
    if (at !== null) lastAtMs = Math.max(0, at);
    maxAtMs = Math.max(maxAtMs, lastAtMs);
    return lastAtMs;
  };
  const rowsOf = (lane: string): ActivityEntry[] => {
    if (!lane) return top;
    let list = children.get(lane);
    if (!list) {
      list = [];
      children.set(lane, list);
    }
    return list;
  };
  const ensureGroup = (id: string, at: number) => {
    let g = groups.get(id);
    if (!g) {
      isResearch = true;
      const entry: ActivityEntry = {
        id: `sq:${id}`,
        atMs: at,
        main: `Sub-question ${groups.size + 1}`,
        detail: options.subQuestionText?.[id],
        tone: 'normal',
        status: 'running',
        group: true,
      };
      g = { entry, index: null, text: options.subQuestionText?.[id] ?? '', running: true };
      groups.set(id, g);
      top.push(entry);
      byId.set(entry.id, entry);
    }
    return g;
  };
  const remove = (entry: ActivityEntry, lane: string) => {
    const rows = rowsOf(lane);
    const i = rows.indexOf(entry);
    if (i >= 0) rows.splice(i, 1);
    byId.delete(entry.id);
    if (laneLast.get(lane) === entry) laneLast.delete(lane);
    if (touched === entry) touched = null;
  };
  const touch = (entry: ActivityEntry, kind: string, call: string | null = null) => {
    touched = entry;
    touchedKind = kind;
    touchedCall = call;
  };
  /** Adds a row to a lane; the lane's previous row is done. */
  const add = (lane: string, id: string, at: number, main: string, detail: string | undefined, tone: ActivityTone, kind: string, call: string | null = null): ActivityEntry => {
    if (lane) ensureGroup(lane, at);
    const prev = laneLast.get(lane);
    if (prev && prev.status === 'running') prev.status = 'done';
    const entry: ActivityEntry = { id, atMs: at, main, detail: detail || undefined, tone, status: 'running' };
    if (lane) entry.parentId = `sq:${lane}`;
    rowsOf(lane).push(entry);
    byId.set(id, entry);
    laneLast.set(lane, entry);
    touch(entry, kind, call);
    return entry;
  };
  /** Updates a row in place (repeated thinking, the SQL so far); adds it the first time. */
  const upsert = (lane: string, id: string, at: number, main: string, detail: string | undefined, tone: ActivityTone, kind: string, call: string | null): ActivityEntry => {
    const existing = byId.get(id);
    if (existing) {
      existing.detail = detail || existing.detail;
      existing.tone = tone;
      touch(existing, kind, call);
      return existing;
    }
    return add(lane, id, at, main, detail, tone, kind, call);
  };
  /** A phase's own activity replaces the row that stood for it. */
  const supersede = (lane: string, phase: string | undefined) => {
    const last = laneLast.get(lane);
    if (!last) return;
    const ph = placeholders.get(last.id);
    if (!ph || last.status !== 'running') return;
    const label = phase ? PROGRESS_STEP_LABELS[phase] : undefined;
    if (ph.phase === phase || (label && label === last.main)) {
      placeholders.delete(last.id);
      remove(last, lane);
    }
  };

  // The run started at the first arrival, or earlier when an activity event's
  // `atMs` (measured by the server from the start of the run) says so
  for (const e of events) {
    if (e.receivedAt === undefined) continue;
    const start = e.type === 'activity' && typeof e.atMs === 'number' ? e.receivedAt - e.atMs : e.receivedAt;
    startedAt = startedAt === undefined ? start : Math.min(startedAt, start);
  }

  for (const e of events) {
    switch (e.type) {
      case 'activity': {
        if (!e.kind) break;
        hasActivity = true;
        const lane = laneOf(e);
        const at = atOf(e);
        const d = (e.detail ?? {}) as Record<string, unknown>;
        const phase = e.phase ?? '';
        const callIndex = n(d.callIndex);
        // A retry before any trace exists has no call index yet
        const call = `${lane}|${phase}|${callIndex ?? 'pre'}`;
        supersede(lane, e.phase);
        switch (e.kind) {
          case 'context_read':
            add(lane, `ctx:${lane}:${at}`, at, 'Reading the conversation', d.followUp === true ? 'follow-up of your last question' : undefined, 'normal', e.kind);
            break;
          case 'datasets_found': {
            const c = n(d.count);
            add(lane, `ds:${lane}:${at}`, at, 'Searching the ontology', c !== null ? `${count(c, 'dataset')} ${c === 1 ? 'matches' : 'match'}` : undefined, 'normal', e.kind);
            break;
          }
          case 'joins_resolved': {
            const c = n(d.count);
            add(lane, `joins:${lane}:${at}`, at, 'Resolving joins', c !== null ? `${count(c, 'join path')} between them` : undefined, 'normal', e.kind);
            break;
          }
          case 'examples_matched': {
            const c = n(d.count);
            add(lane, `ex:${lane}:${at}`, at, 'Checking verified examples', c !== null ? `${c.toLocaleString('en-US')} ${c === 1 ? 'matches' : 'match'}` : undefined, 'normal', e.kind);
            break;
          }
          case 'llm_sent': {
            sentKeys.add(call);
            const effort = str(d.effort);
            const tokens = n(d.promptTokens);
            const parts = [
              str(d.model),
              effort && effort !== 'none' ? `${effort} effort` : null,
              tokens !== null ? `${tokens.toLocaleString('en-US')} tokens of context` : null,
            ].filter(Boolean);
            add(lane, `sent:${call}:${at}`, at, 'Sent to the model', parts.join(' · '), 'normal', e.kind, call);
            break;
          }
          case 'llm_first_token':
            firstToken.add(call);
            add(lane, `first:${call}:${at}`, at, 'Model is replying', undefined, 'normal', e.kind, call);
            break;
          case 'llm_thinking': {
            firstToken.add(call);
            const text = str(d.text);
            upsert(lane, `think:${call}`, at, 'Model is thinking', text ? `“${oneLine(text)}”` : undefined, 'normal', e.kind, call);
            break;
          }
          case 'llm_field': {
            firstToken.add(call);
            const field = str(d.field) ?? '';
            const summary = d.summary;
            const o = objectOf(summary);
            const dataRow = (names: unknown) => {
              const text = namesText(names);
              const total = objectOf(names) ? n(objectOf(names)!.count) : Array.isArray(names) ? names.length : null;
              if (text && total !== 0) upsert(lane, `data:${call}`, at, 'Model picked the data', text, 'normal', 'llm_field', call);
            };
            if (SQL_FIELDS.has(field)) {
              const lines = o ? n(o.lines) : n(summary);
              upsert(lane, `sql:${call}`, at, 'Model is writing the query', lines !== null ? `${count(lines, 'line')} so far` : undefined, 'normal', e.kind, call);
            } else if (field === 'reconcileSql') {
              const lines = o ? n(o.lines) : n(summary);
              upsert(lane, `reconcile:${call}`, at, 'Model is writing the check query', lines !== null ? count(lines, 'line') : undefined, 'normal', e.kind, call);
            } else if (field === 'query' && o) {
              const lines = n(o.lines);
              if (lines !== null && lines > 0) upsert(lane, `sql:${call}`, at, 'Model is writing the query', `${count(lines, 'line')} so far`, 'normal', e.kind, call);
              if (o.datasets !== undefined) dataRow(o.datasets);
            } else if (field === 'queries' && o) {
              const c = n(o.count);
              const lines = Array.isArray(o.lines) ? o.lines.reduce<number>((sum, v) => sum + (n(v) ?? 0), 0) : n(o.lines);
              const parts = [c !== null ? count(c, 'query', 'queries') : null, lines !== null ? count(lines, 'line') : null].filter(Boolean);
              upsert(lane, `sql:${call}`, at, 'Model is writing the query', parts.join(' · ') || undefined, 'normal', e.kind, call);
              if (o.datasets !== undefined) dataRow(o.datasets);
            } else if (field === 'steps' && o) {
              const c = n(o.count);
              const ds = objectOf(o.datasets) ?? o.datasets;
              const names = namesText(ds);
              const parts = [c !== null ? count(c, 'step') : null, names && n(objectOf(ds)?.count) !== 0 ? names : null].filter(Boolean);
              if (parts.length) upsert(lane, `steps:${call}`, at, 'Model planned the steps', parts.join(' · '), 'normal', e.kind, call);
            } else if (DATASET_FIELDS.has(field)) {
              dataRow(summary);
            } else if (!SILENT_FIELDS.has(field)) {
              // Decisions and counts fold into one row per call; nothing to say, no row
              let state = callParts.get(call);
              if (!state) {
                state = { decision: null, parts: new Map() };
                callParts.set(call, state);
              }
              if (DECISION_FIELDS.has(field) && typeof summary === 'string') {
                state.decision = DECISION_TEXT[summary] ?? oneLine(summary.replace(/_/g, ' '));
              } else if (field === 'shouldClarify') {
                if (summary === true || summary === 'true') state.decision = 'will ask a clarifying question';
              } else if (o && n(o.count) !== null && Object.keys(o).length === 1) {
                const part = countPart(field, n(o.count)!);
                if (part) state.parts.set(field, part);
              } else if (o && (o.decision !== undefined || o.newSubQuestions !== undefined)) {
                const text = decisionText(o);
                if (text) state.decision = text;
              } else if (typeof summary === 'string' && !DECISION_FIELDS.has(field)) {
                const text = decisionText(summary);
                if (text) state.parts.set(field, text);
              }
              const detail = [state.decision, ...state.parts.values()].filter(Boolean).join(' · ');
              if (detail) {
                const main = state.decision ? 'Model decided' : WORKING_TEXT[phase] ?? 'Model is working';
                const entry = upsert(lane, `decide:${call}`, at, main, detail, 'normal', e.kind, call);
                entry.main = main;
              }
            }
            break;
          }
          case 'llm_slow':
            upsert(lane, `slow:${call}`, at, 'The model is slow to reply', `no reply for ${seconds(n(d.waitedMs))}`, 'warning', e.kind, call);
            break;
          case 'llm_retry': {
            const attempt = n(d.attempt);
            const max = n(d.maxAttempts);
            const reason = str(d.reason);
            // A second try of the step counts its own attempts, beside those of the call before it
            const own = reason === 'invalid_output' ? ':invalid' : '';
            const tries = attempt !== null ? (max !== null ? `attempt ${attempt} of ${max}` : `attempt ${attempt}`) : null;
            add(
              lane,
              callIndex !== null ? `retry:${call}:${attempt ?? at}${own}` : `retry:${lane}|${phase}|attempt-${attempt ?? at}`,
              at,
              'Asking the model again',
              [tries, RETRY_TEXT[reason as LlmRetryReason]].filter(Boolean).join(', '),
              'warning',
              e.kind,
              call,
            );
            // The new attempt waits for its own first reply
            firstToken.delete(call);
            break;
          }
          case 'llm_timeout': {
            const kind = str(d.kind) as LlmStopKind | null;
            const detail = kind === 'degenerate' ? 'the reply went on with blank text only' : `stopped after ${seconds(n(d.limitMs))}`;
            add(lane, `timeout:${call}`, at, (kind && STOP_TEXT[kind]) || STOP_TEXT.idle, detail, 'error', e.kind, call);
            break;
          }
          case 'concept_lookup': {
            isResearch = true;
            const concept = str(d.concept);
            if (concept && !conceptsSeen.includes(concept)) conceptsSeen.push(concept);
            const used = n(d.used);
            const limit = n(d.limit);
            const parts = [
              conceptsSeen.length ? conceptsSeen.slice(0, 3).join(', ') : null,
              used !== null ? (limit !== null ? `${used} of ${limit} lookups used` : `${count(used, 'lookup')} used`) : null,
            ].filter(Boolean);
            upsert(lane, `concepts:${lane}`, at, 'Exploring business concepts', parts.join(' · '), 'normal', e.kind, null);
            break;
          }
          case 'data_located': {
            isResearch = true;
            const ds = n(d.datasets) ?? 0;
            const cs = n(d.concepts) ?? 0;
            const unmapped = n(d.unmapped) ?? 0;
            let detail = `${count(ds, 'dataset')} mapped from ${count(cs, 'concept')}`;
            if (unmapped > 0) detail += ` · ${count(unmapped, 'concept')} ${unmapped === 1 ? 'has' : 'have'} no data yet`;
            add(lane, `located:${lane}:${at}`, at, 'Locating the data', detail, 'normal', e.kind);
            break;
          }
          case 'combine_started': {
            isResearch = true;
            const inputs = n(d.inputs);
            const engine = d.engine === 'duckdb' ? 'in DuckDB' : d.engine === 'warehouse' ? 'in the warehouse' : null;
            add(lane, `combine:${lane}:${at}`, at, 'Combining results', [inputs !== null ? count(inputs, 'input') : null, engine].filter(Boolean).join(' · '), 'normal', e.kind);
            break;
          }
          case 'corroboration_checked': {
            isResearch = true;
            corroborated += 1;
            const of = Math.max(findings, corroborated);
            upsert(lane, `corroborate:${lane}`, at, 'Cross-checking the findings', `${corroborated} of ${of} checked`, 'normal', e.kind, null);
            break;
          }
          case 'retrieve_done':
          case 'probe_done':
          case 'submit_checked': {
            isResearch = true;
            const step = investigationStep(e.kind, d)!;
            // Two steps can end in the same millisecond, so the row's place is in its key; the step is over when it is told
            add(lane, `${e.kind}:${lane}:${rowsOf(lane).length}:${at}`, at, step.main, step.detail, 'normal', e.kind).status = 'done';
            break;
          }
          default:
            break;
        }
        break;
      }
      case 'phase_start': {
        if (!e.phase) break;
        const label = PROGRESS_STEP_LABELS[e.phase];
        if (!label) break;
        if (e.phase.startsWith('research_')) isResearch = true;
        const lane = laneOf(e);
        const at = atOf(e);
        const last = laneLast.get(lane);
        if (last && last.main === label && placeholders.has(last.id)) {
          // Phases that share a step are one row (router and planner both read the question)
          last.status = 'running';
          placeholders.set(last.id, { entry: last, phase: e.phase });
          touch(last, 'phase');
          break;
        }
        const entry = add(lane, `phase:${lane}:${e.phase}:${at}`, at, label, undefined, 'normal', 'phase');
        placeholders.set(entry.id, { entry, phase: e.phase });
        break;
      }
      case 'phase_complete': {
        if (!e.phase) break;
        const lane = laneOf(e);
        atOf(e);
        const last = laneLast.get(lane);
        if (last && placeholders.get(last.id)?.phase === e.phase) last.status = 'done';
        break;
      }
      case 'step_start': {
        if (typeof e.stepId !== 'number') break;
        const lane = laneOf(e);
        const at = atOf(e);
        const part = partsIn(lane).get(e.stepId);
        if (part) {
          const from = part.sourceKey ? (options.connectionName?.(part.sourceKey) ?? part.sourceKey) : 'a connection';
          add(lane, `step:${lane}:${e.stepId}`, at, `Reading from ${from}`, part.datasets.join(', ') || undefined, 'normal', 'step');
          break;
        }
        add(lane, `step:${lane}:${e.stepId}`, at, `Working on step ${e.stepId}`, str(e.description) ?? undefined, 'normal', 'step');
        break;
      }
      case 'tool_start': {
        // The join of what the parts read; a combine of Deep research has its own `combine_started`
        if (e.name !== 'combine_findings' || partsIn(laneOf(e)).size === 0) break;
        const lane = laneOf(e);
        const at = atOf(e);
        add(lane, `join:${lane}:${at}`, at, 'Joining the results in Knecta', undefined, 'normal', 'join');
        break;
      }
      case 'step_complete': {
        if (typeof e.stepId !== 'number') break;
        atOf(e);
        const entry = byId.get(`step:${laneOf(e)}:${e.stepId}`);
        if (entry) entry.status = 'done';
        break;
      }
      case 'research_brief': {
        isResearch = true;
        const at = atOf(e);
        const subs = e.brief?.subQuestions?.length ?? null;
        if (subs !== null) total = total ?? subs;
        add('', `brief:${at}`, at, 'Brief ready', subs !== null ? count(subs, 'sub-question') : undefined, 'normal', 'research_brief');
        break;
      }
      case 'sub_question_start': {
        if (!e.subQuestionId) break;
        isResearch = true;
        const at = atOf(e);
        // A top-level row still open is done once the sub-questions start
        const prev = laneLast.get('');
        if (prev && prev.status === 'running') prev.status = 'done';
        const g = ensureGroup(String(e.subQuestionId), at);
        if (typeof e.index === 'number') g.index = e.index;
        if (typeof e.total === 'number') total = e.total;
        if (str(e.text)) g.text = str(e.text)!;
        g.running = true;
        g.entry.atMs = at;
        g.entry.status = 'running';
        g.entry.main = g.index !== null ? (total !== null ? `Sub-question ${g.index} of ${total}` : `Sub-question ${g.index}`) : g.entry.main;
        g.entry.detail = g.text || g.entry.detail;
        break;
      }
      case 'sub_question_complete': {
        if (!e.subQuestionId) break;
        isResearch = true;
        const lane = String(e.subQuestionId);
        const at = atOf(e);
        const g = ensureGroup(lane, at);
        g.running = false;
        const status = e.status ?? '';
        const queries = n(e.queries);
        if (queries !== null) sqQueries += queries;
        if (e.budget) budget = e.budget;
        const words = FINDING_WORDS[status] ?? 'ready';
        const number = g.index ?? [...groups.keys()].indexOf(lane) + 1;
        add(lane, `finding:${lane}`, at, `Finding ${number} ${words}`, queries !== null ? count(queries, 'query', 'queries') : undefined, status === 'not_answerable' ? 'warning' : 'normal', 'sub_question_complete');
        const last = laneLast.get(lane);
        if (last) last.status = 'done';
        g.entry.status = 'done';
        break;
      }
      case 'finding':
        findings += 1;
        break;
      case 'research_stopped': {
        isResearch = true;
        const at = atOf(e);
        const row = add('', `stopped:${at}`, at, 'Stopped at a limit', str(e.message) ?? undefined, 'warning', 'research_stopped');
        row.status = 'done';
        break;
      }
      case 'llm_call_start':
        llmCallStarts += 1;
        break;
      case 'message_complete':
        endedAt = e.receivedAt;
        atOf(e);
        break;
      case 'message_error': {
        endedAt = e.receivedAt;
        const at = atOf(e);
        error = str(e.message) ?? str(e.error) ?? 'The answer could not be finished.';
        if (touchedKind !== 'llm_timeout') {
          add('', `error:${at}`, at, 'The answer stopped with an error', error, 'error', 'message_error');
        }
        break;
      }
      default:
        break;
    }
  }

  const ended = endedAt !== undefined || options.ended === true;
  // Display order: each sub-question's rows right under it
  const entries: ActivityEntry[] = [];
  for (const row of top) {
    entries.push(row);
    if (row.group) {
      const id = row.id.slice(3);
      for (const child of children.get(id) ?? []) entries.push(child);
    }
  }
  if (ended) for (const row of entries) row.status = 'done';

  let current = touched as ActivityEntry | null;
  if (current && touchedKind === 'llm_sent' && touchedCall && !firstToken.has(touchedCall) && !ended) {
    // Nothing has come back yet: the line says so, the log keeps the model and context
    current = { ...current, main: 'Sent to the model', detail: 'waiting for the first reply' };
  }
  const tk = touchedKind as string | null;
  const slow = !ended && current !== null && current.tone === 'warning' && (tk === 'llm_slow' || tk === 'llm_retry');

  let research: ResearchLineState | null = null;
  if (isResearch) {
    const running = [...groups.values()].filter((g) => g.running && g.entry.status === 'running');
    const b = budget as ResearchBudgetSnapshot | null;
    research = {
      running: running.map((g) => ({ id: g.entry.id.slice(3), text: g.text || g.entry.main })),
      done: [...groups.values()].filter((g) => !g.running).length,
      total: total ?? (b ? b.maxSubQuestions ?? null : null),
      started: groups.size,
      queries: b ? Math.max(b.queries ?? 0, sqQueries) : sqQueries,
      maxQueries: b && typeof b.maxQueries === 'number' ? b.maxQueries : null,
      costUsd: b && b.costKnown && typeof b.costUsd === 'number' ? b.costUsd : null,
      budgetUsd: b && typeof b.budgetUsd === 'number' ? b.budgetUsd : null,
    };
  }

  const line: ActivityLineState = {
    hasActivity,
    steps: entries.filter((e) => !e.group).length,
    modelCalls: llmCallStarts > 0 ? llmCallStarts : sentKeys.size,
    slow,
    error,
    startedAt,
    ended,
    spanMs: startedAt !== undefined && endedAt !== undefined ? endedAt - startedAt : maxAtMs > 0 && ended ? maxAtMs : null,
    research,
  };
  return { entries, current, line };
}

/** The research part of the line: "1 of 4 done · 6 of 20 queries · $0.31 of $2.00". */
export function researchBudgetText(r: ResearchLineState): string {
  const parts: string[] = [];
  if (r.total !== null) parts.push(`${r.done} of ${r.total} done`);
  else if (r.started > 0) parts.push(`${r.done} done`);
  if (r.maxQueries !== null) parts.push(`${r.queries} of ${r.maxQueries} queries`);
  else if (r.queries > 0) parts.push(count(r.queries, 'query', 'queries'));
  if (r.costUsd !== null) parts.push(r.budgetUsd !== null ? `${formatUsd(r.costUsd)} of ${formatUsd(r.budgetUsd)}` : `${formatUsd(r.costUsd)} spent`);
  return parts.join(' · ');
}

export type LineOutcome = 'running' | 'answered' | 'failed' | 'stopped' | 'clarification';

export interface LineText {
  main: string;
  detail?: string;
  tone: ActivityTone;
}

/** "1 min 5 s", "48 s": the research summary's duration. */
function minSec(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  return m > 0 ? `${m} min ${total % 60} s` : `${total} s`;
}

/**
 * The words of the line: what the agent does now while it runs, the summary
 * once the answer has ended. `totalMs` is the answer's duration when known.
 */
export function activityLineText(feed: ProgressFeed, outcome: LineOutcome, totalMs: number | null): LineText | null {
  const { line, current } = feed;
  const r = line.research;
  if (outcome === 'running') {
    if (r && r.running.length > 0) {
      return {
        main: r.running.length === 1 ? r.running[0].text : `${r.running.length} sub-questions running`,
        detail: researchBudgetText(r) || undefined,
        tone: 'normal',
      };
    }
    if (!current) return null;
    return { main: current.main, detail: current.detail, tone: current.tone };
  }
  const time = totalMs !== null ? (r ? minSec(totalMs) : formatStepDuration(totalMs)) : null;
  const steps = count(line.steps, 'step');
  const calls = line.modelCalls > 0 ? count(line.modelCalls, 'model call') : null;
  if (outcome === 'failed') {
    return {
      main: line.error ?? 'The answer stopped',
      detail: [time ? `after ${time}` : null, steps].filter(Boolean).join(' · '),
      tone: line.error ? 'error' : 'warning',
    };
  }
  if (outcome === 'clarification') {
    return { main: time ? `Asked for clarification after ${time}` : 'Asked for clarification', detail: [steps, calls].filter(Boolean).join(' · '), tone: 'normal' };
  }
  if (r) {
    const parts = [
      count(Math.max(r.started, r.done), 'sub-question'),
      count(r.queries, 'query', 'queries'),
      r.costUsd !== null ? formatUsd(r.costUsd) : null,
    ].filter(Boolean);
    return { main: time ? `Researched in ${time}` : 'Researched', detail: parts.join(' · '), tone: 'normal' };
  }
  if (outcome === 'stopped') {
    return { main: time ? `Ended after ${time}` : 'Ended', detail: [steps, calls].filter(Boolean).join(' · '), tone: 'normal' };
  }
  return { main: time ? `Answered in ${time}` : 'Answered', detail: [steps, calls].filter(Boolean).join(' · '), tone: 'normal' };
}
