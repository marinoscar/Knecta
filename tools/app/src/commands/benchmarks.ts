import { writeFileSync } from 'fs';
import { resolve } from 'path';
import { Command } from 'commander';
import { apiRequest } from '../lib/api-client.js';
import { GLYPHS, c } from '../utils/brand.js';
import * as output from '../utils/output.js';
import { cliTimeOptions, formatCliTime, localTimeOptions, type CliTimeOptions } from '../utils/time.js';

/**
 * `app benchmarks …`: the Benchmarks feature from the command line (BM.23,
 * #260; docs/specs/BENCHMARKS.md). Every command calls the API
 * (`/api/benchmarks/…`) and prints the objects it returns: the CLI computes
 * no figure (spec P8). Reading needs `benchmarks:read`; install, restore,
 * checks, run and cancel need `benchmarks:run` (install and restore also
 * `ontologies:write`).
 *
 * Every function throws on an API error; the Commander action prints it and
 * exits 1. `run --wait` returns exit code 1 when the benchmark ends failed or
 * cancelled.
 */

// ─── API shapes (the fields the CLI reads) ──────────────────────────────────

export type BenchmarkStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';

/** The steps of a background operation; the API counts, the CLI prints. */
export interface JobProgress {
  percent: number;
  stepIndex: number;
  stepCount: number;
  steps: Array<{ key: string; state: string }>;
}

export interface SuiteSummary {
  key: string;
  version: number | string;
  title: string;
  state: string;
  progress?: JobProgress | null;
  counts?: { questions?: number; categories?: number };
  install?: { status?: string; errorMessage?: string | null; adminSql?: string | null } | null;
}

export interface BenchmarkArmSummary {
  ref: string;
  label: string;
  provider?: string;
  model?: string | null;
  /** The registered model of the arm and its display name at the start; null on an arm by provider. */
  modelId?: string | null;
  modelName?: string | null;
  mode: 'ontology' | 'schema_only';
  semantics?: 'gold' | 'generated' | null;
}

export interface BenchmarkSummary {
  id: string;
  name: string;
  status: BenchmarkStatus;
  suiteKey: string;
  suiteVersion: string;
  semanticsState?: string;
  arms: BenchmarkArmSummary[];
  progress: { total: number; done: number; byVerdict: Record<string, number> };
  budgetUsd: number | null;
  spentUsd: number | null;
  costKnown: boolean;
  topArm: { ref: string; label: string; accuracy: number | null; interval: [number, number] | null; provisional: boolean } | null;
  headlineWithheld: boolean;
  headlineWithheldReason: string | null;
  ontologyLift: { points: number | null } | null;
  errorMessage?: string | null;
  baselineId?: string | null;
  commit?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
}

interface Interval {
  low: number;
  high: number;
}

export interface ScorecardArm {
  ref: string;
  label: string;
  mode: string;
  control: boolean;
  trials: number;
  errors: number;
  skipped: number;
  accuracy: { passes: number; fails: number; judged: number; rate: number | null; interval: Interval | null };
  allTrialsPass: { questions: number; of: number; share: number | null };
  reliabilityScore: number | null;
  cost: { totalUsd: number | null; perCorrectUsd: number | null; atLeast: boolean };
  latency: { medianMs: number | null; p90Ms: number | null };
  medianLlmCalls: number | null;
  ranking: { rank: number; tied: boolean; provisional: boolean };
  failureReasons: Array<{ reason: string; count: number }>;
}

export interface Scorecard {
  format: 'benchmark-scorecard';
  version: number;
  health: { executedTrials: number; errorTrials: number; errorRate: number | null; maxErrorRate: number; headlineWithheld: boolean; reason: string | null };
  arms: ScorecardArm[];
  ontologyLift: Array<{ controlArmRef: string; ontologyArmRef: string; accuracyDeltaPoints: number | null; fixedQuestionIds: string[]; brokenQuestionIds: string[] }> | null;
}

export interface CheckRun {
  id: string;
  suiteKey: string;
  suiteVersion: string;
  status: 'running' | 'completed' | 'failed';
  startedAt: string;
  completedAt: string | null;
  progress?: JobProgress | null;
  results: {
    error?: string;
    durationMs?: number;
    checks?: Array<{ name: string; outcome: string; total: number; passed: number; reason?: string; metrics?: Record<string, unknown> }>;
  } | null;
}

interface Delta {
  baseline: number | null;
  current: number | null;
  delta: number | null;
  direction: 'better' | 'worse' | 'same' | 'not_comparable';
  withinNoise: boolean;
}

export interface Comparison {
  current: { id: string; name: string; commit: string | null; semanticsState: string | null };
  baseline: { id: string; name: string; commit: string | null; semanticsState: string | null };
  settingsDifferences: string[];
  arms: Array<{
    current: { ref: string; label: string };
    baseline: { ref: string; label: string };
    matchedBy: string;
    deltas: Record<string, Delta>;
    comparedQuestions: number;
    flipped: { fixed: Array<{ questionId: string }>; broken: Array<{ questionId: string }> };
  }>;
  unmatchedArms: { current: Array<{ ref: string; label: string }>; baseline: Array<{ ref: string; label: string }> };
}

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** Statuses after which a benchmark no longer changes. */
export const ENDED_STATUSES: readonly BenchmarkStatus[] = ['completed', 'cancelled', 'failed'];
/** Statuses that make `run --wait` exit non-zero. */
export const FAILING_STATUSES: readonly BenchmarkStatus[] = ['cancelled', 'failed'];

// ─── HTTP ────────────────────────────────────────────────────────────────────

interface ErrorBody {
  code?: string;
  message?: string | string[];
}

async function failure(response: Response, fallback: string): Promise<Error> {
  let body: ErrorBody = {};
  try {
    body = (await response.json()) as ErrorBody;
  } catch {
    // not JSON
  }
  const message = Array.isArray(body.message) ? body.message.join('; ') : body.message;
  const text = message || `${fallback} (HTTP ${response.status})`;
  return new Error(body.code ? `${text} [${body.code}]` : text);
}

/** A JSON API call: returns `data` of the `{ data }` envelope, or throws the API's message. */
async function call<T>(path: string, fallback: string, init: RequestInit = {}): Promise<T> {
  const response = await apiRequest(path, init);
  if (!response.ok) throw await failure(response, fallback);
  if (response.status === 204) return undefined as T;
  const body = (await response.json()) as { data?: T };
  return (body && typeof body === 'object' && 'data' in body ? body.data : body) as T;
}

const post = (body?: unknown): RequestInit => ({
  method: 'POST',
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

// ─── Formatting ──────────────────────────────────────────────────────────────

const pct = (v: number | null | undefined): string => (v == null ? '-' : `${(v * 100).toFixed(1)}%`);
const usd = (v: number | null | undefined, atLeast = false): string =>
  v == null ? '-' : `${atLeast ? '≥ ' : ''}$${v.toFixed(v < 1 ? 4 : 2)}`;
/** A cost that is null because no price is known: never shown as 0. */
const cost = (v: number | null | undefined, atLeast = false): string => (v == null ? 'unknown' : usd(v, atLeast));
const secs = (ms: number | null | undefined): string => (ms == null ? '-' : `${(ms / 1000).toFixed(1)}s`);

/** A benchmark status in its colour. */
export function statusText(status: string): string {
  switch (status) {
    case 'completed':
    case 'passed':
    case 'factory':
      return c.success(status);
    case 'failed':
      return c.error(status);
    case 'cancelled':
    case 'inconclusive':
    case 'modified':
    case 'not_installed':
      return c.warning(status);
    default:
      return c.info(status);
  }
}

/** The headline of a benchmark: the leading arm's accuracy and interval, or "Headline withheld". */
export function headlineText(b: Pick<BenchmarkSummary, 'topArm' | 'headlineWithheld' | 'headlineWithheldReason'>): string {
  if (b.headlineWithheld) return `Headline withheld${b.headlineWithheldReason ? ` (${b.headlineWithheldReason})` : ''}`;
  if (!b.topArm || b.topArm.accuracy == null) return '-';
  const interval = b.topArm.interval ? ` [${pct(b.topArm.interval[0])}, ${pct(b.topArm.interval[1])}]` : '';
  return `${pct(b.topArm.accuracy)}${interval}${b.topArm.provisional ? ' provisional' : ''}`;
}

function progressText(b: Pick<BenchmarkSummary, 'progress'>): string {
  const v = b.progress.byVerdict ?? {};
  return `${b.progress.done}/${b.progress.total} trials (pass ${v.pass ?? 0}, fail ${v.fail ?? 0}, error ${v.error ?? 0}, skipped ${v.skipped ?? 0})`;
}

function truncate(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, width - 1)}${GLYPHS.ellipsis}` : text;
}

// ─── Suites ──────────────────────────────────────────────────────────────────

export async function listSuites(options: { json?: boolean } = {}): Promise<SuiteSummary[]> {
  const suites = await call<SuiteSummary[]>('/benchmarks/suites', 'Failed to list suites');
  if (options.json) {
    console.log(JSON.stringify(suites, null, 2));
    return suites;
  }
  output.header('Benchmark suites');
  output.blank();
  if (suites.length === 0) {
    output.info('No suites');
    return suites;
  }
  const widths = [18, 8, 26, 10, 14];
  output.tableHeader(['KEY', 'VERSION', 'TITLE', 'QUESTIONS', 'STATE'], widths);
  for (const s of suites) {
    output.tableRow(
      [s.key, String(s.version), truncate(s.title, 26), String(s.counts?.questions ?? '-'), statusText(s.state)],
      widths
    );
  }
  return suites;
}

export interface SuiteOpOptions {
  json?: boolean;
  wait?: boolean;
  intervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** States of a suite while an operation runs. */
const SUITE_BUSY = ['installing', 'reloading', 'restoring', 'uninstalling'];

/** "Step 2 of 6: load data (12%)" */
export function stepText(p: JobProgress): string {
  const key = p.steps[p.stepIndex - 1]?.key.replace(/_/g, ' ') ?? '';
  return `Step ${p.stepIndex} of ${p.stepCount}: ${key} (${p.percent}%)`;
}

/** Prints the progress of a wait, one line per change; nothing with `--json`. */
function progressPrinter(json?: boolean): (progress: JobProgress | null | undefined) => void {
  let last = '';
  return (progress) => {
    const text = progress && !json ? stepText(progress) : '';
    if (text && text !== last) output.dim(text);
    last = text || last;
  };
}

async function waitForSuite(key: string, options: SuiteOpOptions): Promise<SuiteSummary> {
  const sleep = options.sleep ?? defaultSleep;
  const deadline = Date.now() + (options.timeoutMs ?? 30 * 60 * 1000);
  const print = progressPrinter(options.json);
  for (;;) {
    const suite = await call<SuiteSummary>(`/benchmarks/suites/${encodeURIComponent(key)}`, 'Failed to read the suite');
    if (!SUITE_BUSY.includes(suite.state)) return suite;
    print(suite.progress);
    if (Date.now() > deadline) throw new Error(`Timed out waiting for suite ${key} (state ${suite.state})`);
    await sleep(options.intervalMs ?? 3000);
  }
}

function reportSuite(suite: SuiteSummary, verb: string): void {
  if (suite.state === 'failed') {
    output.error(`Suite ${suite.key} ${verb} failed${suite.install?.errorMessage ? `: ${suite.install.errorMessage}` : ''}`);
    if (suite.install?.adminSql) {
      output.dim('A PostgreSQL administrator runs this, then retry:');
      console.log(suite.install.adminSql);
    }
    return;
  }
  output.success(`Suite ${suite.key} is ${suite.state === 'not_installed' ? 'uninstalled' : suite.state}`);
}

async function suiteOperation(
  key: string,
  request: { path: string; init: RequestInit },
  verb: string,
  options: SuiteOpOptions
): Promise<SuiteSummary | unknown> {
  const started = await call<{ key: string; status?: string }>(
    `/benchmarks/suites/${encodeURIComponent(key)}${request.path}`,
    `Failed to ${verb} the suite`,
    request.init
  );
  if (!options.wait) {
    if (options.json) console.log(JSON.stringify(started, null, 2));
    else output.info(`Suite ${key}: ${verb} started. Follow it with: app benchmarks suites`);
    return started;
  }
  if (!options.json) output.info(`Suite ${key}: ${verb} started; waiting${GLYPHS.ellipsis}`);
  const suite = await waitForSuite(key, options);
  if (options.json) console.log(JSON.stringify(suite, null, 2));
  else reportSuite(suite, verb);
  if (suite.state === 'failed') process.exitCode = 1;
  return suite;
}

export function installSuite(key: string, options: SuiteOpOptions = {}): Promise<SuiteSummary | unknown> {
  return suiteOperation(key, { path: '/install', init: post() }, 'install', options);
}

export function restoreSuite(
  key: string,
  options: SuiteOpOptions & { removeGenerated?: boolean } = {}
): Promise<SuiteSummary | unknown> {
  return suiteOperation(
    key,
    { path: '/restore', init: post(options.removeGenerated ? { removeGenerated: true } : undefined) },
    'restore',
    options
  );
}

/** Deletes the database, connection, model and ontology of a suite; with `wait`, until nothing is left. */
export function uninstallSuite(key: string, options: SuiteOpOptions = {}): Promise<SuiteSummary | unknown> {
  return suiteOperation(key, { path: '', init: { method: 'DELETE' } }, 'uninstall', options);
}

// ─── Component checks ────────────────────────────────────────────────────────

export interface ChecksOptions extends SuiteOpOptions {
  /** Show the latest run instead of starting one. */
  latest?: boolean;
}

export function printCheckRun(run: CheckRun, time: CliTimeOptions = localTimeOptions()): void {
  output.header(`Component checks ${GLYPHS.dot} ${run.suiteKey} v${run.suiteVersion}`);
  output.keyValue('Run', run.id);
  output.keyValue('Status', statusText(run.status));
  output.keyValue('Started', formatCliTime(run.startedAt, time));
  if (run.status === 'running' && run.progress) output.keyValue('Progress', stepText(run.progress));
  if (run.results?.error) output.error(run.results.error);
  const checks = run.results?.checks ?? [];
  if (checks.length === 0) return;
  output.blank();
  const widths = [24, 14, 10, 30];
  output.tableHeader(['CHECK', 'OUTCOME', 'PASSED', 'NOTE'], widths);
  for (const check of checks) {
    output.tableRow(
      [check.name, statusText(check.outcome), `${check.passed}/${check.total}`, check.reason ?? ''],
      widths
    );
  }
}

export async function runChecks(suite: string, options: ChecksOptions = {}): Promise<CheckRun> {
  let run: CheckRun;
  if (options.latest) {
    run = await call<CheckRun>(`/benchmarks/checks/latest?suite=${encodeURIComponent(suite)}`, 'Failed to read the latest checks');
  } else {
    run = await call<CheckRun>('/benchmarks/checks', 'Failed to start the checks', post({ suite }));
    if (options.wait) {
      const sleep = options.sleep ?? defaultSleep;
      const deadline = Date.now() + (options.timeoutMs ?? 30 * 60 * 1000);
      const print = progressPrinter(options.json);
      while (run.status === 'running') {
        print(run.progress);
        if (Date.now() > deadline) throw new Error(`Timed out waiting for check run ${run.id}`);
        await sleep(options.intervalMs ?? 2000);
        run = await call<CheckRun>(`/benchmarks/checks/${run.id}`, 'Failed to read the check run');
      }
    }
  }
  if (options.json) console.log(JSON.stringify(run, null, 2));
  else {
    printCheckRun(run, await cliTimeOptions());
    if (!options.latest && !options.wait && run.status === 'running') {
      output.blank();
      output.dim(`Follow it with: app benchmarks checks ${suite} --latest`);
    }
  }
  if (run.status === 'failed') process.exitCode = 1;
  return run;
}

// ─── Benchmarks ──────────────────────────────────────────────────────────────

export async function listBenchmarks(options: { page?: number; limit?: number; json?: boolean } = {}): Promise<Paginated<BenchmarkSummary>> {
  const params = new URLSearchParams();
  if (options.page) params.set('page', String(options.page));
  if (options.limit) params.set('pageSize', String(options.limit));
  const query = params.toString();
  const result = await call<Paginated<BenchmarkSummary>>(`/benchmarks${query ? `?${query}` : ''}`, 'Failed to list benchmarks');
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  output.header('Benchmarks');
  output.blank();
  if (result.items.length === 0) {
    output.info('No benchmarks yet. Start one with: app benchmarks run --arm model:<name>');
    return result;
  }
  const widths = [36, 22, 10, 12, 30];
  output.tableHeader(['ID', 'NAME', 'STATUS', 'TRIALS', 'HEADLINE'], widths);
  for (const b of result.items) {
    output.tableRow(
      [b.id, truncate(b.name, 22), statusText(b.status), `${b.progress.done}/${b.progress.total}`, headlineText(b)],
      widths
    );
  }
  output.blank();
  output.dim(`Page ${result.page} of ${result.totalPages} (${result.total} total)`);
  return result;
}

/** One arm of `POST /api/benchmarks`. */
export interface ArmInput {
  /** A registered model, in place of provider and model. */
  modelId?: string;
  provider?: string;
  providerId?: string;
  model?: string;
  mode: 'ontology' | 'schema_only';
  semantics?: 'gold' | 'generated';
  /** Data Agent mode of an ontology arm (`--agent-mode`); never on a schema-only arm. */
  agentMode?: 'deep_research';
  label?: string;
  ref?: string;
}

export type AgentMode = 'standard' | 'deep_research';
export const AGENT_MODES: readonly AgentMode[] = ['standard', 'deep_research'];

/** Parse `--agent-mode`: `standard` or `deep_research`. */
export function parseAgentMode(value: string): AgentMode {
  const mode = value.trim();
  if (!(AGENT_MODES as readonly string[]).includes(mode)) {
    throw new Error(`--agent-mode must be ${AGENT_MODES.join(' or ')}, not "${value}"`);
  }
  return mode as AgentMode;
}

/** An arm as typed: `modelName` is a display name that `resolveArmModels` turns into `modelId`. */
export type ParsedArm = ArmInput & { modelName?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `model:<id or name>`, then settings of the arm. A name may hold any other comma or `=`. */
const MODEL_ARM = /^model:(.*?)((?:,\s*(?:mode|semantics|label|ref)\s*=[^,]*)*)$/;

const ARM_KEYS = new Set(['modelId', 'provider', 'providerId', 'model', 'mode', 'semantics', 'label', 'ref']);

/**
 * Parse an `--arm` value: `model:<id or display name>` (a registered model),
 * `provider[:model]`, or `key=value` pairs separated by commas:
 * `provider=openai,model=gpt-5.5,mode=schema_only`. Pairs may also follow `model:`.
 */
export function parseArm(spec: string): ParsedArm {
  const text = spec.trim();
  if (!text) throw new Error('Empty --arm value');
  const arm: Record<string, string> = {};
  const registered = MODEL_ARM.exec(text);
  const named = registered?.[1].trim();
  if (registered && !named) throw new Error(`--arm "${spec}" names no model: use model:<id or display name>`);
  const pairs = registered ? registered[2].replace(/^,/, '') : text;
  if (named && UUID.test(named)) arm.modelId = named;
  if (!registered && !text.includes('=')) {
    const [provider, ...rest] = text.split(':');
    arm.provider = provider;
    if (rest.length) arm.model = rest.join(':');
  } else if (pairs) {
    for (const part of pairs.split(',')) {
      const eq = part.indexOf('=');
      if (eq <= 0) throw new Error(`Invalid --arm part "${part}": use key=value`);
      const key = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (!ARM_KEYS.has(key)) throw new Error(`Unknown --arm key "${key}" (one of ${[...ARM_KEYS].join(', ')})`);
      arm[key] = value;
    }
  }
  if (arm.modelId && (arm.provider || arm.providerId || arm.model)) {
    throw new Error(`--arm "${spec}": use either modelId, or a provider and a model`);
  }
  if (!registered && !arm.modelId && !arm.provider && !arm.providerId) throw new Error(`--arm "${spec}" names no provider`);
  const mode = arm.mode ?? 'ontology';
  if (mode !== 'ontology' && mode !== 'schema_only') throw new Error(`--arm mode must be ontology or schema_only, not "${mode}"`);
  if (arm.semantics && arm.semantics !== 'gold' && arm.semantics !== 'generated') {
    throw new Error(`--arm semantics must be gold or generated, not "${arm.semantics}"`);
  }
  const result: ParsedArm = { mode };
  if (named && !arm.modelId) result.modelName = named;
  for (const key of ['modelId', 'provider', 'providerId', 'model', 'label', 'ref'] as const) if (arm[key]) result[key] = arm[key];
  if (arm.semantics) result.semantics = arm.semantics as ArmInput['semantics'];
  return result;
}

interface RegisteredModel {
  id: string;
  name: string;
  provider: string;
  enabled: boolean;
}

/**
 * Every registered model, those that are off too (`llm_providers:write`); for
 * anyone else the models they may ask with.
 */
async function registeredModels(): Promise<RegisteredModel[]> {
  const response = await apiRequest('/llm/providers?scope=all');
  if (response.ok) {
    const { data } = (await response.json()) as { data: { providers: Array<{ name: string; models: Array<Omit<RegisteredModel, 'provider'>> }> } };
    return data.providers.flatMap((p) => p.models.map(({ id, name, enabled }) => ({ id, name, enabled, provider: p.name })));
  }
  if (response.status !== 403) throw await failure(response, 'Failed to list the models');
  const { models } = await call<{ models: Array<{ id: string; name: string; provider: { name: string } }> }>('/llm/models', 'Failed to list the models');
  return models.map(({ id, name, provider }) => ({ id, name, provider: provider.name, enabled: true }));
}

const modelLine = (m: RegisteredModel): string => `  ${m.name} (${m.provider}${m.enabled ? '' : ', off'}): model:${m.id}`;

/** Turns the display names of `model:<name>` arms into ids; a name of no model or of several is refused with the list. */
export async function resolveArmModels(arms: ParsedArm[]): Promise<ArmInput[]> {
  if (!arms.some((a) => a.modelName)) return arms;
  const models = await registeredModels();
  return arms.map(({ modelName, ...arm }) => {
    if (!modelName) return arm;
    const found = models.filter((m) => m.name.trim().toLowerCase() === modelName.toLowerCase());
    if (found.length === 1) return { ...arm, modelId: found[0].id };
    if (found.length > 1) throw new Error([`Several models are named "${modelName}". Use the id of one:`, ...found.map(modelLine)].join('\n'));
    throw new Error(
      models.length > 0
        ? [`No model is named "${modelName}". The models are:`, ...models.map(modelLine)].join('\n')
        : `No model is named "${modelName}": there is no model that you can see`
    );
  });
}

export interface RunOptions {
  suite: string;
  name?: string;
  arms: string[];
  /** Add a schema-only control twin for each ontology arm (ontology lift). */
  control?: boolean;
  /**
   * Data Agent mode of every ontology arm (`--agent-mode`). `deep_research`
   * never goes on a schema-only (control) arm, which stays schema-only.
   */
  agentMode?: AgentMode;
  categories?: string[];
  questions?: string[];
  trials?: number;
  budget?: number;
  timeout?: number;
  baseline?: string;
  /** Print the estimate and stop. */
  estimate?: boolean;
  wait?: boolean;
  intervalMs?: number;
  json?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

/** The body of a start or an estimate; `parsed` has the arms once their model names are resolved. */
export function buildStartBody(options: RunOptions, parsed?: ArmInput[]): Record<string, unknown> {
  if (!options.arms || options.arms.length === 0) throw new Error('At least one --arm is required (for example --arm openai, or --arm model:<name>)');
  const arms: ArmInput[] = [...(parsed ?? options.arms.map(parseArm))];
  if (options.control) {
    for (const arm of arms.filter((a) => a.mode === 'ontology')) {
      arms.push({
        ...(arm.modelId ? { modelId: arm.modelId } : {}),
        ...(arm.provider ? { provider: arm.provider } : {}),
        ...(arm.providerId ? { providerId: arm.providerId } : {}),
        ...(arm.model ? { model: arm.model } : {}),
        mode: 'schema_only',
      });
    }
  }
  if (options.agentMode === 'deep_research') {
    // The control arm is schema-only by design: it has no agent, so Deep research applies to ontology arms only.
    const ontologyArms = arms.filter((a) => a.mode === 'ontology');
    if (ontologyArms.length === 0) {
      throw new Error('--agent-mode deep_research needs an ontology arm: a control (schema_only) arm has no agent and stays schema-only');
    }
    for (const arm of ontologyArms) arm.agentMode = 'deep_research';
  }
  const body: Record<string, unknown> = {
    name: options.name ?? `CLI ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
    suite: options.suite,
    arms,
  };
  if (options.categories?.length) body.categories = options.categories;
  if (options.questions?.length) body.questionIds = options.questions;
  if (options.trials !== undefined) body.trialsPerQuestion = options.trials;
  if (options.budget !== undefined) body.budgetUsd = options.budget;
  if (options.timeout !== undefined) body.trialTimeoutSeconds = options.timeout;
  if (options.baseline) body.baselineId = options.baseline;
  return body;
}

interface Estimate {
  trials: number;
  questions: number;
  trialsPerQuestion: number;
  /** Null when no price is known for any arm. */
  spendUsd: { low: number; high: number } | null;
  costKnown: boolean;
  durationSeconds: { low: number; high: number };
  budgetUsd: number;
  /** Null when the cost is not known. */
  mayExceedBudget: boolean | null;
  basis: { description: string; research?: { description: string } };
}

function printEstimate(e: Estimate): void {
  output.header('Estimate');
  output.keyValue('Trials', `${e.trials} (${e.questions} questions × ${e.trialsPerQuestion})`);
  output.keyValue('Spend', e.spendUsd ? `${usd(e.spendUsd.low, !e.costKnown)} to ${usd(e.spendUsd.high, !e.costKnown)}` : 'unknown');
  output.keyValue('Time', `${Math.round(e.durationSeconds.low / 60)} to ${Math.round(e.durationSeconds.high / 60)} min`);
  output.keyValue('Budget', usd(e.budgetUsd));
  output.dim(e.basis.description);
  if (e.basis.research) output.dim(e.basis.research.description);
  if (!e.costKnown) output.warn('A model has no price: what it spends is not known, and the budget does not count it.');
  if (e.mayExceedBudget) output.warn('The spend may reach the budget: the remaining trials are then skipped.');
}

export async function waitForBenchmark(
  id: string,
  options: { intervalMs?: number; sleep?: (ms: number) => Promise<void>; onProgress?: (b: BenchmarkSummary) => void } = {}
): Promise<BenchmarkSummary> {
  const sleep = options.sleep ?? defaultSleep;
  let last = '';
  for (;;) {
    const b = await call<BenchmarkSummary>(`/benchmarks/${id}`, 'Failed to read the benchmark');
    const line = `${b.status} ${b.progress.done}/${b.progress.total}`;
    if (line !== last) {
      options.onProgress?.(b);
      last = line;
    }
    if (ENDED_STATUSES.includes(b.status)) return b;
    await sleep(options.intervalMs ?? 5000);
  }
}

/** Exit code for an ended benchmark: 1 when it failed or was cancelled. */
export function exitCodeFor(status: BenchmarkStatus): number {
  return FAILING_STATUSES.includes(status) ? 1 : 0;
}

/**
 * Start a benchmark. With `wait`, poll until it ends and return exit code 1
 * when it failed or was cancelled.
 */
export async function runBenchmark(options: RunOptions): Promise<{ benchmark: BenchmarkSummary | null; exitCode: number }> {
  const body = buildStartBody(options, await resolveArmModels(options.arms.map(parseArm)));
  if (options.estimate) {
    const estimate = await call<Estimate>('/benchmarks/estimate', 'Failed to estimate the benchmark', post(body));
    if (options.json) console.log(JSON.stringify(estimate, null, 2));
    else printEstimate(estimate);
    return { benchmark: null, exitCode: 0 };
  }
  let benchmark = await call<BenchmarkSummary>('/benchmarks', 'Failed to start the benchmark', post(body));
  if (!options.json) {
    output.success(`Benchmark ${benchmark.id} ${benchmark.status}: ${benchmark.progress.total} trials`);
  }
  if (!options.wait) {
    if (options.json) console.log(JSON.stringify(benchmark, null, 2));
    else output.dim(`Follow it with: app benchmarks show ${benchmark.id}`);
    return { benchmark, exitCode: 0 };
  }
  benchmark = await waitForBenchmark(benchmark.id, {
    intervalMs: options.intervalMs,
    sleep: options.sleep,
    onProgress: options.json ? undefined : (b) => output.dim(`${b.status} ${GLYPHS.dot} ${progressText(b)}`),
  });
  const exitCode = exitCodeFor(benchmark.status);
  if (options.json) {
    console.log(JSON.stringify(benchmark, null, 2));
  } else {
    output.blank();
    const summary = `Benchmark ${benchmark.id} ${benchmark.status} ${GLYPHS.dot} ${headlineText(benchmark)}`;
    if (exitCode === 0) output.success(summary);
    else output.error(`${summary}${benchmark.errorMessage ? ` ${GLYPHS.dot} ${benchmark.errorMessage}` : ''}`);
  }
  return { benchmark, exitCode };
}

function printScorecard(card: Scorecard): void {
  output.header('Scorecard');
  if (card.health.headlineWithheld) {
    output.warn(`Headline withheld${card.health.reason ? `: ${card.health.reason}` : ''}`);
  }
  output.dim(
    `Errors: ${card.health.errorTrials} of ${card.health.executedTrials} trials (${pct(card.health.errorRate)}, limit ${pct(card.health.maxErrorRate)})`
  );
  output.blank();
  const widths = [4, 36, 24, 10, 8, 14, 8];
  output.tableHeader(['#', 'ARM', 'ACCURACY [95%]', 'ALL PASS', 'RELIAB.', 'PER CORRECT', 'P50'], widths);
  for (const arm of card.arms) {
    const accuracy = card.health.headlineWithheld
      ? 'withheld'
      : arm.accuracy.rate == null
        ? '-'
        : `${pct(arm.accuracy.rate)} [${pct(arm.accuracy.interval?.low)}, ${pct(arm.accuracy.interval?.high)}]`;
    const tags = [arm.control ? 'control' : '', arm.ranking.tied ? 'tied' : '', arm.ranking.provisional ? 'provisional' : '']
      .filter(Boolean)
      .join(', ');
    output.tableRow(
      [
        String(arm.ranking.rank),
        truncate(`${arm.label}${tags ? ` (${tags})` : ''}`, 36),
        accuracy,
        `${arm.allTrialsPass.questions}/${arm.allTrialsPass.of}`,
        arm.reliabilityScore == null ? '-' : arm.reliabilityScore.toFixed(2),
        arm.cost.totalUsd == null ? 'unknown' : usd(arm.cost.perCorrectUsd, arm.cost.atLeast),
        secs(arm.latency.medianMs),
      ],
      widths
    );
  }
  output.blank();
  if (!card.ontologyLift || card.ontologyLift.length === 0) {
    output.keyValue('Lift', 'Not measured');
  } else {
    for (const lift of card.ontologyLift) {
      const points = lift.accuracyDeltaPoints == null ? '-' : `${lift.accuracyDeltaPoints > 0 ? '+' : ''}${lift.accuracyDeltaPoints} points`;
      output.keyValue(
        'Lift',
        `${lift.ontologyArmRef} vs ${lift.controlArmRef}: ${points} (fixed ${lift.fixedQuestionIds.length}, broken ${lift.brokenQuestionIds.length})`
      );
    }
  }
}

export async function showBenchmark(id: string, options: { json?: boolean } = {}): Promise<{ benchmark: BenchmarkSummary; scorecard: Scorecard }> {
  const benchmark = await call<BenchmarkSummary>(`/benchmarks/${encodeURIComponent(id)}`, 'Failed to read the benchmark');
  const scorecard = await call<Scorecard>(`/benchmarks/${encodeURIComponent(id)}/scorecard`, 'Failed to read the scorecard');
  if (options.json) {
    console.log(JSON.stringify({ benchmark, scorecard }, null, 2));
    return { benchmark, scorecard };
  }
  const time = await cliTimeOptions();
  output.header(`Benchmark ${GLYPHS.dot} ${benchmark.name}`);
  output.keyValue('ID', benchmark.id);
  output.keyValue('Status', statusText(benchmark.status));
  output.keyValue('Suite', `${benchmark.suiteKey} v${benchmark.suiteVersion}${benchmark.semanticsState ? ` (${benchmark.semanticsState})` : ''}`);
  output.keyValue('Progress', progressText(benchmark));
  output.keyValue('Spend', `${cost(benchmark.spentUsd, !benchmark.costKnown)} of ${usd(benchmark.budgetUsd)}`);
  output.keyValue('Commit', benchmark.commit ?? 'Not recorded');
  output.keyValue('Started', formatCliTime(benchmark.startedAt, time));
  if (benchmark.completedAt) output.keyValue('Ended', formatCliTime(benchmark.completedAt, time));
  if (benchmark.errorMessage) output.error(benchmark.errorMessage);
  printScorecard(scorecard);
  return { benchmark, scorecard };
}

function deltaText(d: Delta | undefined, kind: 'rate' | 'usd' | 'ms' | 'num'): string {
  if (!d) return '-';
  const fmt = (v: number | null): string =>
    v == null ? '-' : kind === 'rate' ? pct(v) : kind === 'usd' ? usd(v) : kind === 'ms' ? secs(v) : v.toFixed(2);
  const change = `${fmt(d.baseline)} → ${fmt(d.current)}`;
  if (d.direction === 'not_comparable') return change;
  if (d.withinNoise || d.direction === 'same') return `${change} (within noise)`;
  return d.direction === 'better' ? c.success(`${change} (better)`) : c.error(`${change} (worse)`);
}

export async function compareBenchmarks(id: string, options: { baseline?: string; json?: boolean } = {}): Promise<Comparison> {
  const query = options.baseline ? `?baseline=${encodeURIComponent(options.baseline)}` : '';
  const cmp = await call<Comparison>(`/benchmarks/${encodeURIComponent(id)}/compare${query}`, 'Failed to compare the benchmarks');
  if (options.json) {
    console.log(JSON.stringify(cmp, null, 2));
    return cmp;
  }
  output.header('Compare');
  output.keyValue('Current', `${cmp.current.name} (${cmp.current.commit ?? 'no commit'}, ${cmp.current.semanticsState ?? '-'})`);
  output.keyValue('Baseline', `${cmp.baseline.name} (${cmp.baseline.commit ?? 'no commit'}, ${cmp.baseline.semanticsState ?? '-'})`);
  if (cmp.settingsDifferences.length) output.keyValue('Settings', cmp.settingsDifferences.join(', '));
  for (const arm of cmp.arms) {
    output.blank();
    output.bold(`${arm.current.label} (matched by ${arm.matchedBy})`);
    output.keyValue('Accuracy', deltaText(arm.deltas.accuracy, 'rate'));
    output.keyValue('All pass', deltaText(arm.deltas.allTrialsPass, 'rate'));
    output.keyValue('Reliab.', deltaText(arm.deltas.reliabilityScore, 'num'));
    output.keyValue('Per corr.', deltaText(arm.deltas.costPerCorrectUsd, 'usd'));
    output.keyValue('Latency', deltaText(arm.deltas.latencyMedianMs, 'ms'));
    output.keyValue('Fixed', arm.flipped.fixed.map((f) => f.questionId).join(', ') || 'none');
    output.keyValue('Broken', arm.flipped.broken.map((f) => f.questionId).join(', ') || 'none');
  }
  const unmatched = [...cmp.unmatchedArms.current.map((a) => `current ${a.label}`), ...cmp.unmatchedArms.baseline.map((a) => `baseline ${a.label}`)];
  if (unmatched.length) {
    output.blank();
    output.warn(`Unmatched arms: ${unmatched.join(', ')}`);
  }
  return cmp;
}

export async function exportBenchmark(
  id: string,
  options: { format?: 'json' | 'csv'; output?: string } = {}
): Promise<{ path: string | null; bytes: number }> {
  const format = options.format ?? 'json';
  if (format !== 'json' && format !== 'csv') throw new Error('--format must be json or csv');
  const response = await apiRequest(`/benchmarks/${encodeURIComponent(id)}/export?format=${format}`);
  if (!response.ok) throw await failure(response, 'Failed to export the benchmark');
  const text = await response.text();
  if (options.output === '-') {
    process.stdout.write(text);
    return { path: null, bytes: Buffer.byteLength(text) };
  }
  const path = resolve(options.output ?? `benchmark-${id}.${format}`);
  writeFileSync(path, text);
  output.success(`Wrote ${path}`);
  return { path, bytes: Buffer.byteLength(text) };
}

export async function cancelBenchmark(id: string, options: { json?: boolean } = {}): Promise<BenchmarkSummary> {
  const benchmark = await call<BenchmarkSummary>(`/benchmarks/${encodeURIComponent(id)}/cancel`, 'Failed to cancel the benchmark', post());
  if (options.json) console.log(JSON.stringify(benchmark, null, 2));
  else output.success(`Benchmark ${benchmark.id} ${benchmark.status}`);
  return benchmark;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ─── Commander ───────────────────────────────────────────────────────────────

const collect = (value: string, previous: string[] = []): string[] => [...previous, value];
const list = (value: string, previous: string[] = []): string[] => [
  ...previous,
  ...value.split(',').map((v) => v.trim()).filter(Boolean),
];

function positiveNumber(name: string): (value: string) => number {
  return (value: string) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
    return n;
  };
}

function action<A extends unknown[]>(fn: (...args: A) => Promise<unknown>): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (error) {
      output.error((error as Error).message);
      process.exit(1);
    }
  };
}

export function registerBenchmarkCommands(program: Command): void {
  const cmd = program
    .command('benchmarks')
    .description('Answer benchmarks and component checks (needs benchmarks:read; operations benchmarks:run)');

  cmd
    .command('suites')
    .description('List benchmark suites with their install state')
    .option('--json', 'Output as JSON')
    .action(action((options: { json?: boolean }) => listSuites(options)));

  cmd
    .command('install')
    .description('Install a suite (database, semantic model, ontology, value index)')
    .argument('[suite]', 'Suite key', 'knecta-fixture')
    .option('--wait', 'Wait until the install ends')
    .option('--json', 'Output as JSON')
    .action(action((suite: string, options: SuiteOpOptions) => installSuite(suite, options)));

  cmd
    .command('restore')
    .description('Restore a suite to factory settings')
    .argument('[suite]', 'Suite key', 'knecta-fixture')
    .option('--remove-generated', 'Also delete the generated semantics variant')
    .option('--wait', 'Wait until the restore ends')
    .option('--json', 'Output as JSON')
    .action(action((suite: string, options: SuiteOpOptions & { removeGenerated?: boolean }) => restoreSuite(suite, options)));

  cmd
    .command('uninstall')
    .description('Uninstall a suite: its database, connection, semantic model and ontology (benchmark results stay)')
    .argument('<suite>', 'Suite key')
    .option('--wait', 'Wait until the uninstall ends')
    .option('--json', 'Output as JSON')
    .action(action((suite: string, options: SuiteOpOptions) => uninstallSuite(suite, options)));

  cmd
    .command('checks')
    .description('Run the component checks of a suite (no chat-model call)')
    .argument('[suite]', 'Suite key', 'knecta-fixture')
    .option('--latest', 'Show the latest run instead of starting one')
    .option('--wait', 'Wait until the run ends')
    .option('--json', 'Output as JSON')
    .action(action((suite: string, options: ChecksOptions) => runChecks(suite, options)));

  cmd
    .command('list')
    .description('List benchmarks, newest first')
    .option('--page <number>', 'Page number', '1')
    .option('--limit <number>', 'Items per page', '20')
    .option('--json', 'Output as JSON')
    .action(
      action((options: { page: string; limit: string; json?: boolean }) =>
        listBenchmarks({ page: parseInt(options.page, 10), limit: parseInt(options.limit, 10), json: options.json })
      )
    );

  cmd
    .command('run')
    .description('Start a benchmark (spends LLM budget)')
    .option('--suite <key>', 'Suite key', 'knecta-fixture')
    .option('--name <name>', 'Benchmark name')
    .option(
      '--arm <spec>',
      'An arm: model:<id or display name> of a registered model, provider[:model], or key=value pairs (modelId, provider, providerId, model, mode, semantics, label, ref). Repeat for more arms',
      collect,
      []
    )
    .option('--control', 'Add a schema-only control arm for each ontology arm (ontology lift)')
    .option(
      '--agent-mode <mode>',
      'Data Agent mode of every ontology arm: standard or deep_research (control arms stay schema-only; also with --estimate)',
      parseAgentMode
    )
    .option('--category <names>', 'Only these categories (comma separated, repeatable)', list, [])
    .option('--question <ids>', 'Only these question ids (comma separated, repeatable)', list, [])
    .option('--trials <n>', 'Trials per question', positiveNumber('--trials'))
    .option('--budget <usd>', 'Budget in USD', positiveNumber('--budget'))
    .option('--timeout <seconds>', 'Trial timeout in seconds', positiveNumber('--timeout'))
    .option('--baseline <id>', 'Remember this benchmark as the baseline')
    .option('--estimate', 'Only print the estimate (trials, spend, time); start nothing')
    .option('--wait', 'Poll until the benchmark ends; exit 1 when it failed or was cancelled')
    .option('--interval <seconds>', 'Poll interval with --wait', positiveNumber('--interval'), 5)
    .option('--json', 'Output as JSON')
    .action(
      action(
        async (options: {
          suite: string;
          name?: string;
          arm: string[];
          control?: boolean;
          agentMode?: AgentMode;
          category: string[];
          question: string[];
          trials?: number;
          budget?: number;
          timeout?: number;
          baseline?: string;
          estimate?: boolean;
          wait?: boolean;
          interval: number;
          json?: boolean;
        }) => {
          const { exitCode } = await runBenchmark({
            suite: options.suite,
            name: options.name,
            arms: options.arm,
            control: options.control,
            agentMode: options.agentMode,
            categories: options.category,
            questions: options.question,
            trials: options.trials,
            budget: options.budget,
            timeout: options.timeout,
            baseline: options.baseline,
            estimate: options.estimate,
            wait: options.wait,
            intervalMs: options.interval * 1000,
            json: options.json,
          });
          if (exitCode !== 0) process.exit(exitCode);
        }
      )
    );

  cmd
    .command('show')
    .description('Show a benchmark and its scorecard')
    .argument('<id>', 'Benchmark id')
    .option('--json', 'Output as JSON')
    .action(action((id: string, options: { json?: boolean }) => showBenchmark(id, options)));

  cmd
    .command('compare')
    .description('Compare a benchmark with a baseline (default: its stored baseline)')
    .argument('<id>', 'Benchmark id')
    .option('--baseline <id>', 'Baseline benchmark id')
    .option('--json', 'Output as JSON')
    .action(action((id: string, options: { baseline?: string; json?: boolean }) => compareBenchmarks(id, options)));

  cmd
    .command('export')
    .description('Download the scorecard as JSON or CSV')
    .argument('<id>', 'Benchmark id')
    .option('--format <format>', 'json or csv', 'json')
    .option('-o, --output <file>', 'Output file ("-" for stdout); default benchmark-<id>.<format>')
    .action(action((id: string, options: { format?: 'json' | 'csv'; output?: string }) => exportBenchmark(id, options)));

  cmd
    .command('cancel')
    .description('Cancel a queued or running benchmark')
    .argument('<id>', 'Benchmark id')
    .option('--json', 'Output as JSON')
    .action(action((id: string, options: { json?: boolean }) => cancelBenchmark(id, options)));
}
