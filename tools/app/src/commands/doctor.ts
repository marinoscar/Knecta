import { writeFileSync } from 'fs';
import { resolve } from 'path';
import { Command } from 'commander';
import { apiRequest } from '../lib/api-client.js';
import { AccessRefusedError } from '../lib/access-errors.js';
import { GLYPHS, c } from '../utils/brand.js';
import * as output from '../utils/output.js';
import { cliTimeOptions, formatCliTime, localTimeOptions, timeZoneLabel, type CliTimeOptions } from '../utils/time.js';

/**
 * `app doctor …`: the Ontology Doctor from the command line (OD.15, #583;
 * docs/research/ontology-doctor.md). Every command calls the API
 * (`/api/ontologies/:id/doctor/…`) and prints what it returns: the CLI works
 * out no verdict and no count. Reading needs `ontologies:read`; `run` needs
 * `ontologies:write`.
 *
 * Exit codes, so that a pipeline can act on them:
 * - 0: done; with `run --wait`, the `--fail-on` level is not open
 * - 1: `run --wait` found the `--fail-on` level open, or the run failed or was cancelled
 * - 2: a usage or API error
 *
 * Every function throws on a usage or API error; the Commander action prints
 * it on stderr (stdout may carry a report) and exits 2.
 */

// ─── API shapes (the fields the CLI reads) ──────────────────────────────────

export type DoctorTier = 'quick' | 'full';
export type DoctorRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type DoctorVerdict = 'healthy' | 'needs_attention' | 'needs_treatment';

/** Open findings per severity, as the API counts them (not folded, not acknowledged). */
export interface DoctorCounts {
  breaking: number;
  degraded: number;
  inconclusive: number;
  info: number;
}

export interface DoctorLayer {
  layer: string;
  status: string;
  checked: number;
  /** `code` or `code:<count>`. */
  notes?: string[];
}

/** The steps of a run. `stepIndex` is the running step, counted from 1. */
export interface DoctorProgress {
  status: string;
  stepIndex: number;
  stepCount: number;
  steps: Array<{ key: string; state: string; done: number | null; total: number | null }>;
}

export interface DoctorRunSummary {
  id: string;
  tier: DoctorTier;
  trigger: string;
  status: DoctorRunStatus;
  verdict: DoctorVerdict | null;
  counts: DoctorCounts;
  layers: DoctorLayer[];
  errorCode: string | null;
  /** `id` is null when no person started the run (a schedule). */
  startedBy: { id: string | null; name: string } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  affectedConcepts: number;
}

export type DoctorRunDetail = DoctorRunSummary & { progress?: DoctorProgress | null };

export interface DoctorOverview {
  enabled: boolean;
  /** The latest completed run. */
  latest: DoctorRunSummary | null;
  /** Set when the newest ended run failed after `latest`. */
  previousFailure: { runId: string; errorCode: string | null; finishedAt: string | null } | null;
  live: {
    runId: string;
    tier: DoctorTier;
    trigger: string;
    status: string;
    progress: DoctorProgress | null;
    startedAt: string | null;
  } | null;
  nextRunAt?: string | null;
}

export interface DoctorFinding {
  id: string;
  code: string;
  severity: string;
  subject: { kind: string; key: string };
  /** `sourceKeys`: the connections a relationship joins; `sampledKeys`: its proof compared a sample of their keys. */
  evidence?: { reason?: unknown; sourceKeys?: unknown; sampledKeys?: unknown };
  treatment: { action: string };
  /** Set on a finding a check-up kept from the last full examination. */
  carriedFromCheckedAt?: string | null;
}

interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  /** Absent from an older API. */
  totalPages?: number;
}

export const FAIL_ON_LEVELS = ['breaking', 'degraded'] as const;
export type FailOn = (typeof FAIL_ON_LEVELS)[number];
export const REPORT_FORMATS = ['json', 'md'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

/** Statuses after which a run no longer changes. */
export const ENDED_STATUSES: readonly DoctorRunStatus[] = ['completed', 'failed', 'cancelled'];
/** Most findings of one severity that `run --wait` prints; the report has them all. */
export const MAX_PRINTED_FINDINGS = 50;
/** Failed polls in a row after which `run --wait` gives up (2.5 minutes at the default interval). */
export const MAX_POLL_FAILURES = 30;

const DEFAULT_INTERVAL_MS = 5_000;
/** Longer than the longest full examination (2 hours) plus time in the queue. */
const DEFAULT_WAIT_MS = 3 * 60 * 60 * 1000;
/** Time limit of one poll, so that a connection that hangs does not stop the wait. */
const POLL_TIMEOUT_MS = 30_000;
/** Within one step, progress is printed at most this often. */
const PROGRESS_EVERY_MS = 60_000;
const MAX_PAGE_SIZE = 100;

// ─── HTTP ────────────────────────────────────────────────────────────────────

/** An answer of the API that is not a success. */
export class DoctorApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string
  ) {
    super(message);
  }
}

/** An API older than the CLI answers a route it does not have with the framework's own 404. */
const NO_DOCTOR = 'This API has no Ontology Doctor yet. Update Knecta to use it';
const NO_EXPORT = 'This API cannot export reports yet. Update Knecta to use it';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Which id of the path the API could not read, for its "uuid is expected" answer. */
function malformedId(path: string): string {
  const [, ontology = '', run] = /^\/ontologies\/([^/?]+)\/doctor(?:\/runs\/([^/?]+))?/.exec(path) ?? [];
  const [name, id] = run !== undefined && UUID.test(ontology) ? ['run', run] : ['ontology', ontology];
  return `"${decodeURIComponent(id)}" is not ${name === 'run' ? 'a run' : 'an ontology'} id. Copy the id from ${
    name === 'run' ? 'app doctor history' : 'the address of the ontology page'
  }`;
}

/** " in 42 seconds" from `Retry-After`, or ''. */
function retryIn(response: Response): string {
  const seconds = Number(response.headers.get('retry-after') ?? NaN);
  return Number.isInteger(seconds) && seconds > 0 ? ` in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}` : '';
}

async function failure(response: Response, path: string, fallback: string, missingRoute = NO_DOCTOR): Promise<DoctorApiError> {
  let body: { code?: string; message?: string | string[] } = {};
  try {
    body = ((await response.json()) as typeof body | null) ?? {};
  } catch {
    // not JSON
  }
  const message = Array.isArray(body.message) ? body.message.join('; ') : body.message;
  if (response.status === 404 && message?.startsWith('Cannot ')) return new DoctorApiError(missingRoute, 404, body.code);
  if (response.status === 400 && message?.includes('uuid is expected')) return new DoctorApiError(malformedId(path), 400, body.code);
  const wait = response.status === 429 ? retryIn(response) : '';
  if (wait) return new DoctorApiError(`Too many requests. Try again${wait}${body.code ? ` [${body.code}]` : ''}`, 429, body.code);
  const text = message || `${fallback} (HTTP ${response.status})`;
  return new DoctorApiError(body.code ? `${text} [${body.code}]` : text, response.status, body.code);
}

/** A JSON API call: returns `data` of the `{ data }` envelope, or throws the API's message. */
async function call<T>(path: string, fallback: string, init: RequestInit = {}): Promise<T> {
  const response = await apiRequest(path, init);
  if (!response.ok) throw await failure(response, path, fallback);
  const body = (await response.json()) as { data?: T };
  return (body && typeof body === 'object' && 'data' in body ? body.data : body) as T;
}

const base = (ontologyId: string): string => `/ontologies/${encodeURIComponent(ontologyId)}/doctor`;
const runPath = (ontologyId: string, runId: string): string => `${base(ontologyId)}/runs/${encodeURIComponent(runId)}`;

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ─── Formatting ──────────────────────────────────────────────────────────────

function duration(ms: number | null | undefined): string {
  if (ms == null) return '-';
  if (ms < 1000) return '<1s';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A code as words: `proving_relationships` → `Proving relationships`. */
function words(code: string): string {
  const text = code.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "3 datasets were", "1 dataset was", "Some datasets were". */
function some(n: number | null, one: string, many = `${one}s`): string {
  return n === null ? `Some ${many} were` : `${n} ${n === 1 ? one : many} ${n === 1 ? 'was' : 'were'}`;
}

/** The layer notes as sentences: the wording of the web app (`findingText.ts`) and of the Markdown report. Change them together. */
const NOTES: Record<string, (n: number | null) => string> = {
  schemas_not_listed: (n) =>
    n === null
      ? 'Some schemas could not be listed, so new tables in them are unknown.'
      : `${n} ${n === 1 ? 'schema' : 'schemas'} could not be listed, so new tables in ${n === 1 ? 'it' : 'them'} are unknown.`,
  dataset_without_table: (n) => `${some(n, 'dataset')} not compared: the source is not a single table.`,
  types_not_compared: (n) => `${some(n, 'column type')} not compared.`,
  computed_fields_not_compared: (n) => `${some(n, 'calculated field')} not compared with the source.`,
  ontology_building: () => 'The ontology was being built, so it was not examined.',
  build_state_unknown: () => 'Knecta has no record of the model this ontology was built from, so it cannot tell whether it is out of date.',
  mappings_not_checked: (n) => `${some(n, 'concept mapping')} not checked.`,
  graph_check_skipped: () => 'The graph was not compared with the ontology.',
  queries_catalog_unread: (n) => `${some(n, 'verified query', 'verified queries')} not checked: the tables could not be read.`,
  queries_sql_unread: (n) => `${some(n, 'verified query', 'verified queries')} not checked: the SQL could not be read.`,
  queries_not_compared: (n) => `${some(n, 'verified query', 'verified queries')} not compared with the source.`,
  full_results_stale: () => 'The results of the full examination are older than the model. Run a full examination.',
  stored_checks_not_run: (n) =>
    n === 1
      ? '1 relationship or metric has never been checked. A full examination tests it.'
      : `${n === null ? 'Some' : n} relationships and metrics have never been checked. A full examination tests them.`,
};

/** A layer note, `code` or `code:<count>`, as a sentence. An unknown code is shown in words, with its count. */
export function noteText(note: string): string {
  const [code, count] = note.split(':');
  const n = count !== undefined && /^\d+$/.test(count) ? Number(count) : null;
  if (Object.prototype.hasOwnProperty.call(NOTES, code)) return NOTES[code](n);
  return `${words(code)}${count ? `: ${count}` : ''}.`;
}

/** The name of a tier, as the web app writes it. */
const tierText = (tier: string): string => (tier === 'full' ? 'Full examination' : 'Check-up');

/** `text` padded to `width`, then coloured by what `state` (a verdict or a status) means. */
function tone(state: string, text: string, width = 0): string {
  const padded = text.padEnd(width);
  switch (state) {
    case 'healthy':
    case 'completed':
    case 'ok':
      return c.success(padded);
    case 'needs_treatment':
    case 'failed':
      return c.error(padded);
    case 'needs_attention':
    case 'cancelled':
    case 'issues':
    case 'inconclusive':
    case 'skipped':
      return c.warning(padded);
    default:
      return c.info(padded);
  }
}

/** The verdict of a run in words and colour. */
export function verdictText(verdict: string | null): string {
  return verdict ? tone(verdict, words(verdict)) : 'No verdict';
}

export function countsText(counts: DoctorCounts): string {
  const separator = ` ${GLYPHS.dot} `;
  return [
    counts.breaking > 0 ? c.error(`${counts.breaking} breaking`) : `${counts.breaking} breaking`,
    counts.degraded > 0 ? c.warning(`${counts.degraded} degraded`) : `${counts.degraded} degraded`,
    counts.inconclusive > 0 ? c.warning(`${counts.inconclusive} inconclusive`) : `${counts.inconclusive} inconclusive`,
    `${counts.info} info`,
  ].join(separator);
}

/** The steps of a run, in the words of the web app. */
const STEPS: Record<string, string> = {
  loading: 'Read the ontology',
  catalog: 'Read the tables and columns',
  warehouse: 'Check the warehouse',
  semantic_model: 'Check the semantic model',
  business_ontology: 'Check the business ontology',
  verified_queries: 'Check the verified queries',
  proving_relationships: 'Prove relationships',
  dry_running_metrics: 'Dry-run metrics',
  dry_running_verified_queries: 'Dry-run verified queries',
  saving: 'Save the diagnosis',
};

/** The step a run is at. Undefined while it waits, and for an API that does not send steps. */
const currentStep = (progress: DoctorProgress | null | undefined) =>
  progress && progress.status !== 'queued' ? progress.steps?.[progress.stepIndex - 1] : undefined;

/** "Step 3 of 6 · Prove relationships · 86 of 200". */
function progressText(progress: DoctorProgress | null | undefined): string {
  const step = currentStep(progress);
  if (!progress || !step) return '';
  return output.stepText({ index: progress.stepIndex, count: progress.stepCount, title: STEPS[step.key] ?? words(step.key), done: step.done, total: step.total });
}

const FAILURE_REASONS: Record<string, string> = {
  timeout: 'it took too long',
  interrupted: 'the API restarted while it ran',
  internal_error: 'an internal error',
  model_unreadable: 'the semantic model could not be read',
};

function failureReason(code: string | null): string {
  if (!code) return 'no reason recorded';
  return FAILURE_REASONS[code] ? `${FAILURE_REASONS[code]} [${code}]` : `[${code}]`;
}

/**
 * What the run could not check, or null when it checked everything. A check
 * that cannot run is never a pass, so this is said even when the exit code is 0.
 */
export function inconclusiveNotice(run: Pick<DoctorRunSummary, 'counts' | 'layers'>): string | null {
  const layers = run.layers.filter((l) => l.status === 'inconclusive' || l.status === 'skipped').map((l) => l.layer.replace(/_/g, ' '));
  if (run.counts.inconclusive === 0 && layers.length === 0) return null;
  const n = run.counts.inconclusive;
  const findings = n > 0 ? `${n} ${n === 1 ? 'check' : 'checks'} could not be decided` : '';
  const unread = layers.length > 0 ? `not fully examined: ${layers.join(', ')}` : '';
  return `Warning: ${[findings, unread].filter(Boolean).join('; ')}. This is not a clean result.`;
}

function printLayers(layers: DoctorLayer[]): void {
  if (layers.length === 0) return;
  output.blank();
  const widths = [20, 14, 9];
  output.tableHeader(['LAYER', 'STATUS', 'CHECKED'], widths);
  for (const l of layers) {
    output.tableRow([words(l.layer), tone(l.status, words(l.status), widths[1]), String(l.checked)], widths);
  }
  // Sentences are too long for a column.
  const notes = layers.flatMap((l) => (l.notes ?? []).map((note) => `${words(l.layer)}: ${noteText(note)}`));
  if (notes.length === 0) return;
  output.blank();
  for (const note of notes) output.dim(note);
}

/** Verdict, counts, times and layers of a completed run. */
function printExamined(run: DoctorRunSummary, time: CliTimeOptions): void {
  output.keyValue('Verdict', verdictText(run.verdict));
  output.keyValue('Findings', countsText(run.counts));
  output.keyValue('Concepts', `${run.affectedConcepts} affected`);
  output.keyValue('Checked', `${formatCliTime(run.finishedAt, time)} (${tierText(run.tier).toLowerCase()}, ${duration(run.durationMs)})`);
  output.keyValue('Run', run.id);
  printLayers(run.layers);
  const notice = inconclusiveNotice(run);
  if (notice) {
    output.blank();
    output.warn(notice);
  }
}

// ─── run ─────────────────────────────────────────────────────────────────────

export interface RunOptions {
  ontology: string;
  full?: boolean;
  wait?: boolean;
  /** Severity that makes `--wait` exit 1 (default `breaking`); `degraded` includes breaking. */
  failOn?: FailOn;
  intervalMs?: number;
  timeoutMs?: number;
  json?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

/** Exit code of an ended run: 1 when it did not complete, or when the `failOn` level is open. */
export function exitCodeFor(run: Pick<DoctorRunSummary, 'status' | 'counts'>, failOn: FailOn = 'breaking'): 0 | 1 {
  if (run.status !== 'completed') return 1;
  const open = failOn === 'degraded' ? run.counts.breaking + run.counts.degraded : run.counts.breaking;
  // `=== 0`, not `> 0`: a count that is missing must not read as a pass.
  return open === 0 ? 0 : 1;
}

/** Whether a failed poll is worth another try: the network, a restart, a rate limit. */
function isTransient(error: unknown): boolean {
  if (error instanceof DoctorApiError) return error.status >= 500 || error.status === 408 || error.status === 429;
  if (error instanceof AccessRefusedError) return false;
  // A refresh of the session that fails on the network reads "Session expired", so that is tried again too.
  return !(error as Error).message.startsWith('Not authenticated');
}

export interface WaitOptions {
  intervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (run: DoctorRunDetail) => void;
}

/**
 * Poll a run until it ends. Failed polls are tried again, up to
 * `MAX_POLL_FAILURES` in a row. Giving up never touches the run on the server.
 */
export async function waitForRun(ontologyId: string, runId: string, options: WaitOptions = {}): Promise<DoctorRunDetail> {
  const sleep = options.sleep ?? defaultSleep;
  const interval = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_WAIT_MS);
  const goesOn = `Run ${runId} may still be running on the server. Look with: app doctor status --ontology ${ontologyId}`;
  let failures = 0;
  for (;;) {
    let run: DoctorRunDetail | null = null;
    try {
      run = await call<DoctorRunDetail>(runPath(ontologyId, runId), 'Failed to read the run', {
        signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
      });
      failures = 0;
    } catch (error) {
      if (!isTransient(error)) throw error;
      failures += 1;
      const message = (error as Error).message;
      if (failures >= MAX_POLL_FAILURES) throw new Error(`Gave up after ${failures} failed tries: ${message}. ${goesOn}`);
      if (failures === 1) output.warnStderr(`Could not read the run (${message}). Trying again${GLYPHS.ellipsis}`);
    }
    if (run) {
      if (ENDED_STATUSES.includes(run.status)) return run;
      options.onProgress?.(run);
    }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting. ${goesOn}`);
    await sleep(interval);
  }
}

/** Prints a line when the step changes or first has a count, and then at most once a minute within the step. */
function progressPrinter(): (run: DoctorRunDetail) => void {
  let step = '';
  let line = '';
  let printedAt = 0;
  return (run) => {
    const at = currentStep(run.progress);
    const nextStep = `${run.status} ${at?.key ?? ''} ${!!at?.total}`;
    const nextLine = progressText(run.progress) || words(run.status);
    if (nextLine === line || (nextStep === step && Date.now() - printedAt < PROGRESS_EVERY_MS)) return;
    step = nextStep;
    line = nextLine;
    printedAt = Date.now();
    output.dim(nextLine);
  };
}

/** Up to `limit` open findings of one severity, in the API's order. */
export async function readFindings(ontologyId: string, runId: string, severity: FailOn, limit = MAX_PRINTED_FINDINGS): Promise<DoctorFinding[]> {
  const found: DoctorFinding[] = [];
  for (let page = 1; found.length < limit; page++) {
    const query = new URLSearchParams({
      severity,
      acknowledged: 'false',
      page: String(page),
      pageSize: String(Math.min(limit, MAX_PAGE_SIZE)),
    });
    const result = await call<Page<DoctorFinding>>(`${runPath(ontologyId, runId)}/findings?${query}`, 'Failed to read the findings');
    found.push(...result.items);
    if (result.items.length === 0 || found.length >= result.total) break;
  }
  return found.slice(0, limit);
}

/**
 * What each finding code means, whatever its evidence: the web app
 * (`findingText.ts`) and the report also name what is missing. A new code of
 * the API gets a sentence here.
 */
const CODE_SENTENCES: Record<string, string> = {
  table_removed: 'The warehouse no longer has the table, or Knecta lost access to it.',
  column_removed: 'The model uses the column and the warehouse no longer has it.',
  column_type_changed: 'The column has another type now, so metrics and filters that use it can fail.',
  table_unreadable: 'The table could not be read, so nothing that depends on it was checked.',
  catalog_unsupported_engine: 'Knecta cannot read the tables and columns of this type of database.',
  connection_unavailable: 'The warehouse connection could not be opened, so the source was not checked.',
  new_table: 'The warehouse has a table that the model does not have. Nothing is broken.',
  new_column: 'The table has a column that the model does not have. Nothing is broken.',
  model_schema_invalid: 'The semantic model does not follow its specification, so exports and other tools may not accept it.',
  model_rule_broken: 'Something in the semantic model is missing or names what the model does not have.',
  metric_unresolved: 'The formula names a dataset or field that the model does not have.',
  computed_field_unresolved: 'The formula names a column that does not exist, so queries that use the field fail.',
  relationship_check_failed: 'The relationship failed its last proof, so answers that join these datasets may be wrong or miss rows.',
  metric_check_failed: 'The metric failed its last check, so answers that use it may fail or be wrong.',
  relationship_check_inconclusive: 'The last proof of the relationship ended without a result, so it is not reported as healthy.',
  metric_check_inconclusive: 'The last check of the metric ended without a result, so it is not reported as healthy.',
  ontology_not_ready: 'The last build of the ontology failed, so the Data Agent cannot use it.',
  ontology_out_of_date: 'The semantic model changed after the ontology was built, so the Data Agent works from the older version.',
  concept_mapping_broken: 'The data mapping of the concept names a dataset or field that the model no longer has.',
  projection_stale: 'The last copy of the concepts to the graph did not finish, so the Data Agent may miss recent changes to them.',
  value_index_field_failed: 'The stored values of the field are missing, so the Data Agent cannot match the words of a question to it.',
  graph_out_of_sync: 'The graph does not match the ontology, so the Data Agent may work from an incomplete copy.',
  graph_unreachable: 'The graph database did not answer, so the graph was not compared with the ontology.',
  verified_query_will_fail: 'The SQL names a table or column that the warehouse no longer has.',
  verified_query_disabled: 'The query failed its last validation, so the Data Agent does not use it as an example.',
  relationship_proof_failed: 'The proof on the warehouse failed, so answers that join these datasets may be wrong or empty.',
  relationship_orphan_rows: 'Some rows have no match on the other side, so answers that join these datasets may miss them.',
  relationship_proof_inconclusive: 'The proof did not finish or could not decide, so the relationship is not reported as healthy.',
  metric_dry_run_failed: 'The metric does not run on the warehouse, or returns nothing, so answers that use it fail or are empty.',
  metric_dry_run_inconclusive: 'The dry run did not finish or was not possible, so the metric is not reported as healthy.',
  metric_null_for_groups: 'The metric is empty, not 0, for groups that have rows but none that meets the condition of its numerator.',
  verified_query_dry_run_failed: 'The query does not run on the warehouse, so it cannot be used as an example until it is corrected.',
  verified_query_dry_run_inconclusive: 'The dry run did not finish or was not possible, so the query is not reported as healthy.',
  query_table_removed: 'The query of the dataset reads a table that the warehouse no longer has, so nothing that uses the dataset can be answered.',
  query_dry_run_failed: 'The query of the dataset no longer runs on the warehouse, or fails once it reads rows, so what uses the dataset cannot be answered.',
  query_dry_run_inconclusive: 'The query of the dataset could not be run, so the dataset is not reported as healthy.',
  query_not_read_only: 'The query of the dataset is not read-only. Knecta does not run it, so nothing that uses the dataset can be answered.',
  query_unreadable: 'Knecta could not tell what the query of the dataset does, so it was not run and the dataset is not reported as healthy.',
  query_column_missing: 'The model uses a column that the result of the dataset query no longer has.',
  query_column_type_changed: 'A column of the dataset query changed its type.',
  query_new_column: 'The query of the dataset returns columns the model does not use. Nothing is broken.',
  query_key_not_unique: 'The primary key of the dataset repeats or has empty values in the result of its query, so joins to it can repeat or lose rows.',
  query_key_inconclusive: 'The primary key of the dataset could not be checked, so it is not reported as unique.',
  examination_incomplete: 'The examination did not cover everything. What was not checked is not reported as healthy.',
};

/** What a finding code means, or null for a code this CLI does not know. */
export function codeSentence(code: string): string | null {
  return Object.prototype.hasOwnProperty.call(CODE_SENTENCES, code) ? CODE_SENTENCES[code] : null;
}

/** Reasons for which the API's `rerun_checkup` would end the same way: the codes of `SAME_RESULT` in its `finding-text.ts`. */
export const SAME_RESULT: Readonly<Record<string, readonly string[]>> = {
  relationship_proof_inconclusive: [
    'no_decoy_columns',
    'dense_integer_keys',
    'unsupported_engine',
    'no_rows',
    'sample_too_small',
    'unsupported_type',
    'source_unresolved',
    'column_missing',
  ],
  metric_dry_run_inconclusive: ['no_expression', 'parse_error', 'cross_source_metric', 'source_unresolved', 'dry_run_not_built', 'unsupported_engine', 'input_type_not_supported'],
  verified_query_dry_run_inconclusive: [
    'verified_query_cross_source',
    'verified_query_source_invalid',
    'source_ambiguous',
    'dry_run_skipped',
    'unsupported_engine',
    'query_dataset_not_supported_yet',
    'input_type_not_supported',
  ],
  query_dry_run_inconclusive: ['query_dataset_not_supported_yet', 'unsupported_engine', 'not_supported', 'input_type_not_supported'],
  query_key_inconclusive: ['no_primary_key', 'input_type_not_supported'],
  examination_incomplete: ['over_limit'],
};

/** Only a `rerun_checkup` is replaced: another treatment, such as `change_query_input`, already says what to do. */
const rerunCannotHelp = (f: DoctorFinding) =>
  f.treatment.action === 'rerun_checkup' &&
  Object.prototype.hasOwnProperty.call(SAME_RESULT, f.code) &&
  SAME_RESULT[f.code].includes(String(f.evidence?.reason));

/** Reasons that only a model with several connections has, in the words of the API's `finding-text.ts`. */
export const SOURCE_REASONS: Readonly<Record<string, string>> = {
  source_unresolved: 'The model has several connections and does not say which one it is on.',
  sample_too_small: 'The source table has fewer than 20 different keys, too few to tell a match from chance.',
  unsupported_type: 'The type of a joined column cannot be compared between two connections.',
  cross_source_metric: 'It uses datasets of several connections, and no single query can run it.',
  verified_query_cross_source: 'Its SQL reads tables of several connections, and a verified query runs on one.',
  verified_query_source_invalid: 'The connection chosen for it is no longer in the model, or does not hold its tables.',
  source_ambiguous: 'Its SQL does not tell which connection of the model it runs on.',
};
/** The same reason inside one connection says something else. */
export const DENSE_KEYS_BETWEEN =
  'The target key is a run of whole numbers with few gaps. The serial numbers of any other system match it too, so a match proves nothing.';

const isBetweenConnections = (f: DoctorFinding) =>
  f.code.startsWith('relationship_') && Array.isArray(f.evidence?.sourceKeys) && f.evidence.sourceKeys.length > 0;

/** The lines that explain a finding: its code, and the reason when it comes from having several connections. */
function meaningsOf(f: DoctorFinding): string[] {
  if (f.code === 'relationship_orphan_rows' && f.evidence?.sampledKeys) {
    return [`${f.code} (between connections): Some of the sampled keys have no match on the other side, so answers that join these datasets may miss what belongs to them.`];
  }
  const sentence = codeSentence(f.code);
  const reason = String(f.evidence?.reason);
  const why =
    reason === 'dense_integer_keys' && isBetweenConnections(f)
      ? DENSE_KEYS_BETWEEN
      : Object.prototype.hasOwnProperty.call(SOURCE_REASONS, reason)
        ? SOURCE_REASONS[reason]
        : null;
  return [...(sentence ? [`${f.code}: ${sentence}`] : []), ...(why ? [`${f.code} (${reason}): ${why}`] : [])];
}

/** The findings of one severity as a table; `total` is the API's count, so what is left out is said. */
export function printFindings(
  severity: string,
  findings: DoctorFinding[],
  total: number,
  time: CliTimeOptions = localTimeOptions()
): void {
  output.header(`${words(severity)} findings`);
  const rows = findings.map((f) => [f.code, `${f.subject.kind.replace(/_/g, ' ')} ${f.subject.key}`, rerunCannotHelp(f) ? 'by hand' : f.treatment.action]);
  const columns = ['CODE', 'SUBJECT', 'TREATMENT'];
  // As wide as the longest value: a shortened name would not say what is broken.
  const widths = columns.map((name, i) => Math.max(name.length, ...rows.map((row) => row[i].length)));
  output.tableHeader(columns, widths);
  for (const row of rows) output.tableRow(row, widths);
  if (total > rows.length) output.dim(`and ${total - rows.length} more`);

  const meanings = [...new Set(findings.flatMap(meaningsOf))];
  if (findings.some(rerunCannotHelp)) {
    meanings.push('by hand: another examination gives the same result. The report (app doctor report --format md) says what to do instead.');
  }
  // A check-up does not test a carried finding again, so a correction may not show yet.
  const carried = findings.filter((f) => f.carriedFromCheckedAt);
  if (carried.length > 0) {
    const one = carried.length === 1;
    const subject = carried.length === findings.length ? (one ? 'This one is' : 'These are') : `${carried.length} of these ${one ? 'is' : 'are'}`;
    meanings.push(`${subject} from the full examination of ${formatCliTime(carried[0].carriedFromCheckedAt, time)}. The next full examination tests ${one ? 'it' : 'them'} again.`);
  }
  if (meanings.length === 0) return;
  output.blank();
  for (const line of meanings) output.dim(line);
}

/** An ended run: the verdict with its counts and layers, or why there is none. */
export function printRunResult(run: DoctorRunSummary, time: CliTimeOptions = localTimeOptions()): void {
  if (run.status === 'completed') {
    output.header(`${tierText(run.tier)} ${GLYPHS.dot} result`);
    printExamined(run, time);
    return;
  }
  output.blank();
  if (run.status === 'failed') {
    output.error(`${tierText(run.tier)} ${run.id} failed: ${failureReason(run.errorCode)}`);
  } else {
    output.error(`${tierText(run.tier)} ${run.id} was cancelled`);
  }
}

/**
 * Start a run. With `wait`, poll until it ends, print the result and return
 * the exit code of `exitCodeFor`.
 */
export async function runDoctor(options: RunOptions): Promise<{ runId: string; run: DoctorRunDetail | null; exitCode: 0 | 1 }> {
  // Without --wait there is no result to fail on: a pipeline that relies on it must hear so.
  if (options.failOn && !options.wait) throw new Error('--fail-on needs --wait');
  const { ontology, json } = options;
  const tier: DoctorTier = options.full ? 'full' : 'quick';
  let started: { runId: string; status: string };
  try {
    started = await call(`${base(ontology)}/runs`, 'Failed to start the check-up', { method: 'POST', body: JSON.stringify({ tier }) });
  } catch (error) {
    if (error instanceof DoctorApiError && error.code === 'DOCTOR_RUNNING') {
      throw new Error(
        `A check-up is already running on this ontology, so none was started. Follow it with: app doctor status --ontology ${ontology}`
      );
    }
    throw error;
  }
  const { runId } = started;
  if (!options.wait) {
    if (json) console.log(JSON.stringify(started, null, 2));
    else {
      output.success(`${tierText(tier)} ${runId} ${started.status}`);
      output.dim(`Follow it with: app doctor status --ontology ${ontology}`);
    }
    return { runId, run: null, exitCode: 0 };
  }

  if (!json) output.info(`${tierText(tier)} ${runId} started; waiting${GLYPHS.ellipsis}`);
  const onInterrupt = (): void => {
    output.warnStderr(`Stopped waiting. Run ${runId} goes on; look with: app doctor status --ontology ${ontology}`);
    process.exit(130);
  };
  process.once('SIGINT', onInterrupt);
  let run: DoctorRunDetail;
  try {
    run = await waitForRun(ontology, runId, {
      intervalMs: options.intervalMs,
      timeoutMs: options.timeoutMs,
      sleep: options.sleep,
      onProgress: json ? undefined : progressPrinter(),
    });
  } finally {
    process.removeListener('SIGINT', onInterrupt);
  }

  const exitCode = exitCodeFor(run, options.failOn);
  if (json) {
    console.log(JSON.stringify(run, null, 2));
    const notice = run.status === 'completed' ? inconclusiveNotice(run) : null;
    if (notice) output.warnStderr(notice);
    return { runId, run, exitCode };
  }
  const time = await cliTimeOptions();
  printRunResult(run, time);
  if (run.status === 'completed') {
    // What can make the run exit 1 is named.
    for (const severity of options.failOn === 'degraded' ? FAIL_ON_LEVELS : (['breaking'] as const)) {
      if (run.counts[severity] === 0) continue;
      try {
        printFindings(severity, await readFindings(ontology, runId, severity), run.counts[severity], time);
      } catch (error) {
        // The verdict is known, so the exit code stands; only the list is missing.
        output.warnStderr(`Could not list the ${severity} findings: ${(error as Error).message}`);
      }
    }
    output.blank();
    output.dim(`Full report: app doctor report --ontology ${ontology} --run ${runId} --format md`);
  }
  return { runId, run, exitCode };
}

// ─── status ──────────────────────────────────────────────────────────────────

export function printStatus(overview: DoctorOverview, time: CliTimeOptions = localTimeOptions()): void {
  output.header('Ontology Doctor');
  if (!overview.enabled) output.warn('The Ontology Doctor is switched off.');
  const { latest, live, previousFailure } = overview;
  if (latest) printExamined(latest, time);
  else output.info('No completed check-up yet. Start one with: app doctor run --ontology <id> --wait');
  output.blank();
  output.keyValue('Next', overview.nextRunAt ? formatCliTime(overview.nextRunAt, time) : 'not scheduled');
  if (live) {
    const details = [progressText(live.progress) || words(live.status), live.startedAt ? `since ${formatCliTime(live.startedAt, time)}` : ''];
    output.keyValue('Now', `${tierText(live.tier)} ${live.runId} ${GLYPHS.dot} ${details.filter(Boolean).join(` ${GLYPHS.dot} `)}`);
  }
  if (previousFailure) {
    output.blank();
    output.warn(
      `Warning: the last run failed (${formatCliTime(previousFailure.finishedAt, time)}): ${failureReason(previousFailure.errorCode)}.` +
        (latest ? ' The verdict above is older.' : '')
    );
  }
}

export async function showStatus(options: { ontology: string; json?: boolean }): Promise<DoctorOverview> {
  const overview = await call<DoctorOverview>(base(options.ontology), 'Failed to read the Doctor');
  if (options.json) console.log(JSON.stringify(overview, null, 2));
  else printStatus(overview, await cliTimeOptions());
  return overview;
}

// ─── history ─────────────────────────────────────────────────────────────────

export function printHistory(
  runs: DoctorRunSummary[],
  total: number,
  time: CliTimeOptions = localTimeOptions()
): void {
  output.header('Check-ups');
  if (runs.length === 0) {
    output.info('No check-ups yet. Start one with: app doctor run --ontology <id> --wait');
    return;
  }
  const created = `CREATED (${timeZoneLabel(time)})`;
  const widths = [36, 5, 12, 10, 15, 8, 8, 12, Math.max(20, created.length), 8];
  output.tableHeader(
    ['RUN', 'TIER', 'TRIGGER', 'STATUS', 'VERDICT', 'BREAKING', 'DEGRADED', 'INCONCLUSIVE', created, 'DURATION'],
    widths
  );
  for (const run of runs) {
    // Only a completed run has counts that mean something.
    const count = (n: number): string => (run.status === 'completed' ? String(n) : '-');
    output.tableRow(
      [
        run.id,
        run.tier,
        run.trigger,
        tone(run.status, run.status, widths[3]),
        run.verdict ? tone(run.verdict, words(run.verdict), widths[4]) : (run.errorCode ?? '-'),
        count(run.counts?.breaking),
        count(run.counts?.degraded),
        count(run.counts?.inconclusive),
        formatCliTime(run.createdAt, { ...time, label: false }),
        duration(run.durationMs),
      ],
      widths
    );
  }
  output.dim(`${runs.length} of ${total} check-ups`);
}

export async function listHistory(options: { ontology: string; limit?: number; json?: boolean }): Promise<{ items: DoctorRunSummary[]; total: number }> {
  const limit = options.limit ?? 20;
  const items: DoctorRunSummary[] = [];
  let total = 0;
  for (let page = 1; items.length < limit; page++) {
    const query = new URLSearchParams({ page: String(page), pageSize: String(Math.min(limit, MAX_PAGE_SIZE)) });
    const result = await call<Page<DoctorRunSummary>>(`${base(options.ontology)}/runs?${query}`, 'Failed to read the history');
    items.push(...result.items);
    total = result.total;
    if (result.items.length === 0 || items.length >= total) break;
  }
  const history = { items: items.slice(0, limit), total };
  if (options.json) console.log(JSON.stringify(history, null, 2));
  else printHistory(history.items, total, await cliTimeOptions());
  return history;
}

// ─── report ──────────────────────────────────────────────────────────────────

export interface ReportOptions {
  ontology: string;
  /** Default: the latest completed run. */
  run?: string;
  format?: ReportFormat;
  /** File to write; stdout when absent or `-`. */
  out?: string;
}

/** Fetch the export of a run and pass its bytes on unchanged. */
export async function writeReport(options: ReportOptions): Promise<{ runId: string; path: string | null; bytes: number }> {
  let runId = options.run;
  if (!runId) {
    const overview = await call<DoctorOverview>(base(options.ontology), 'Failed to read the Doctor');
    if (!overview.latest) throw new Error('No completed check-up yet, so there is no report. Start one with: app doctor run');
    runId = overview.latest.id;
  }
  const path = `${runPath(options.ontology, runId)}/export?format=${options.format ?? 'json'}`;
  const response = await apiRequest(path);
  if (!response.ok) throw await failure(response, path, 'Failed to export the report', NO_EXPORT);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (options.out === undefined || options.out === '-') {
    process.stdout.write(bytes);
    return { runId, path: null, bytes: bytes.length };
  }
  const file = resolve(options.out);
  writeFileSync(file, bytes);
  output.success(`Wrote ${file}`);
  return { runId, path: file, bytes: bytes.length };
}

// ─── Commander ───────────────────────────────────────────────────────────────

function oneOf<T extends string>(name: string, value: string, allowed: readonly T[]): T {
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`${name} must be ${allowed.join(' or ')}, not "${value}"`);
}

function positiveInteger(name: string, value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number of 1 or more, not "${value}"`);
  return n;
}

/** An unset variable in a pipeline gives an empty id: `--run ""` must not become "the latest run". */
function refuseEmptyIds(options: { ontology: string; run?: string }): void {
  for (const name of ['ontology', 'run'] as const) {
    if (options[name] !== undefined && options[name]?.trim() === '') throw new Error(`--${name} is empty`);
  }
}

function action<O extends { ontology: string; run?: string }>(fn: (options: O) => Promise<unknown>): (options: O) => Promise<void> {
  return async (options) => {
    try {
      refuseEmptyIds(options);
      await fn(options);
    } catch (error) {
      // stderr: stdout may be carrying a report.
      output.errorStderr((error as Error).message);
      process.exit(2);
    }
  };
}

export function registerDoctorCommands(program: Command): void {
  const cmd = program
    .command('doctor')
    .description('Ontology Doctor: check that an ontology still matches its data (needs ontologies:read; run ontologies:write)')
    // Commander exits 1 on a usage error; here 1 means "findings", so usage errors exit 2. Subcommands inherit it.
    .exitOverride((error) => process.exit(error.exitCode === 0 ? 0 : 2));

  cmd
    .command('run')
    .description('Start a check-up. With --wait: exit 0 when passed, 1 on open findings or a run that did not finish, 2 on an error')
    .requiredOption('--ontology <id>', 'Ontology id')
    .option('--full', 'Full examination: also tests relationships, metrics and verified queries (up to 2 hours)')
    .option('--wait', 'Wait for the result and print it (Ctrl-C stops waiting, not the run)')
    .option('--fail-on <level>', 'With --wait, exit 1 on: breaking (default), or degraded (breaking too)')
    .option('--interval <seconds>', 'Seconds between two looks with --wait', '5')
    .option('--json', 'Output as JSON')
    .action(
      action(
        async (options: { ontology: string; full?: boolean; wait?: boolean; failOn?: string; interval: string; json?: boolean }) => {
          const { exitCode } = await runDoctor({
            ontology: options.ontology,
            full: options.full,
            wait: options.wait,
            failOn: options.failOn === undefined ? undefined : oneOf('--fail-on', options.failOn, FAIL_ON_LEVELS),
            intervalMs: positiveInteger('--interval', options.interval) * 1000,
            json: options.json,
          });
          if (exitCode !== 0) process.exit(exitCode);
        }
      )
    );

  cmd
    .command('status')
    .description('Latest verdict, counts, last and next check-up')
    .requiredOption('--ontology <id>', 'Ontology id')
    .option('--json', 'Output as JSON')
    .action(action((options: { ontology: string; json?: boolean }) => showStatus(options)));

  cmd
    .command('history')
    .description('List the check-ups of an ontology, newest first')
    .requiredOption('--ontology <id>', 'Ontology id')
    .option('--limit <n>', 'How many to list', '20')
    .option('--json', 'Output as JSON')
    .action(
      action((options: { ontology: string; limit: string; json?: boolean }) =>
        listHistory({ ...options, limit: positiveInteger('--limit', options.limit) })
      )
    );

  cmd
    .command('report')
    .description('Write the report of a check-up')
    .requiredOption('--ontology <id>', 'Ontology id')
    .option('--run <id>', 'Run id (default: the latest completed check-up)')
    .option('--format <format>', 'json or md', 'json')
    .option('--out <file>', 'File to write, replaced when it exists (default: stdout)')
    .action(
      action((options: { ontology: string; run?: string; format: string; out?: string }) =>
        writeReport({ ...options, format: oneOf('--format', options.format, REPORT_FORMATS) })
      )
    );
}
