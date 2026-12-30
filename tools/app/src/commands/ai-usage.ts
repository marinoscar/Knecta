import { writeFileSync } from 'fs';
import { Command } from 'commander';
import { apiRequest } from '../lib/api-client.js';
import { resetText } from '../lib/token-budget.js';
import { GLYPHS, c, visibleLength } from '../utils/brand.js';
import * as output from '../utils/output.js';
import { filenameFromDisposition, headerNumber, parseEnum, resolveFormat, resolveTarget } from './data-agent.js';

/**
 * `app ai-usage …`: the tokens Knecta used, from the command line (AIU.12,
 * #999; epic #984). Every command prints or writes what the API returns; the
 * CLI computes no total. Tokens only, never money.
 *
 * - `me` is the caller's own usage and needs no permission.
 * - `summary` and `export` need `ai_usage:read`; `--user <email>` also needs
 *   `users:read` to find the person.
 *
 * Every function throws on an API error; the Commander action prints it and
 * exits 1.
 */

/** The codes `--feature` takes, with their names (`docs/specs/AI-USAGE.md`, "Features"). */
export const FEATURES: Record<string, string> = {
  data_agent: 'Data Agent',
  deep_research: 'Deep research',
  semantic_model_generation: 'Semantic model generation',
  semantic_model_suggestions: 'Synonyms and descriptions',
  semantic_model_drafts: 'Dataset and query drafts',
  domain_suggestions: 'Domain suggestions',
  ontology_build: 'Ontology build',
  business_search: 'Business search',
  verified_queries: 'Verified queries',
  provider_test: 'Provider test',
  benchmarks: 'Benchmarks',
  unattributed: 'Other',
};

export const DETAILS = ['daily', 'daily_feature_model', 'calls'] as const;
export const FORMATS = ['csv', 'json'] as const;

/** Longest period the API answers, in days, both ends included. */
const MAX_DAYS = 366;
/** People in the table of `summary`. */
const PEOPLE_SHOWN = 25;
/** Features in the table of `me`. */
const TOP_FEATURES = 5;

// ─── API shapes ──────────────────────────────────────────────────────────────

type BudgetState = 'none' | 'ok' | 'warning' | 'reached';

interface TokenBudget {
  limit: number | null;
  used: number;
  resetsAt: string;
  state: BudgetState;
}

interface UsageTotals {
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  embeddingTokens: number;
  totalTokens: number;
}

interface UsageFigures {
  from: string;
  to: string;
  historyStartsOn: string | null;
  totals: UsageTotals;
  previousTotalTokens: number;
  byFeature: Array<{ feature: string; calls: number; totalTokens: number; countsTowardCap: boolean }>;
  byModel: Array<{
    provider: string;
    model: string;
    /** Names of the registered model and its provider; null when none, or more than one, matches. */
    displayName?: string | null;
    providerName?: string | null;
    kind: string;
    calls: number;
    totalTokens: number;
  }>;
}

interface MyUsage extends UsageFigures {
  budget: TokenBudget;
}

interface UsageSummary extends UsageFigures {
  activeUsers: number;
  totalUsers: number;
  capsToday: { reached: number; warning: number };
  person: { email: string; displayName: string | null; budget: TokenBudget; daysAtCap: number } | null;
}

interface Page<T> {
  items: T[];
  total: number;
  totalPages: number;
}

interface UsageUserRow extends UsageTotals {
  userId: string | null;
  email: string | null;
  today: { used: number; limit: number | null; state: BudgetState };
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

interface ErrorBody {
  code?: string;
  message?: string | string[];
}

async function failure(response: Response, fallback: string): Promise<Error> {
  let body: ErrorBody = {};
  try {
    body = ((await response.json()) as ErrorBody | null) ?? {};
  } catch {
    // not JSON
  }
  const message = Array.isArray(body.message) ? body.message.join('; ') : body.message;
  if (response.status === 403 && message) return new Error(message);
  // An API older than the CLI answers a route it does not have with the framework's own 404.
  if (response.status === 404 && message?.startsWith('Cannot ')) {
    return new Error('This API has no AI usage yet. Update Knecta to use it');
  }
  const text = message || `${fallback} (HTTP ${response.status})`;
  return new Error(body.code ? `${text} [${body.code}]` : text);
}

async function get(path: string, params: URLSearchParams, fallback: string): Promise<Response> {
  const query = params.toString();
  const response = await apiRequest(`${path}${query ? `?${query}` : ''}`);
  if (!response.ok) throw await failure(response, fallback);
  return response;
}

/** `data` of the `{ data }` envelope. */
async function getData<T>(path: string, params: URLSearchParams, fallback: string): Promise<T> {
  return ((await (await get(path, params, fallback)).json()) as { data: T }).data;
}

// ─── Options ─────────────────────────────────────────────────────────────────

export interface PeriodOptions {
  from?: string;
  to?: string;
}

export interface FilterOptions extends PeriodOptions {
  user?: string;
  feature?: string;
  model?: string;
}

/** A UTC day `YYYY-MM-DD` that exists. */
export function parseDay(name: string, value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${name} must be a UTC day YYYY-MM-DD (got "${value}")`);
  const day = new Date(`${value}T00:00:00.000Z`);
  // 2026-02-31 is no date in some engines and 3 March in others.
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) {
    throw new Error(`${name} is not a day that exists (got "${value}")`);
  }
  return value;
}

export function periodParams(options: PeriodOptions): URLSearchParams {
  const params = new URLSearchParams();
  if (options.from !== undefined) params.set('from', parseDay('--from', options.from));
  if (options.to !== undefined) params.set('to', parseDay('--to', options.to));
  if (options.from !== undefined && options.to !== undefined) {
    if (options.from > options.to) throw new Error('--from must not be after --to');
    const days = (Date.parse(options.to) - Date.parse(options.from)) / 86_400_000 + 1;
    if (days > MAX_DAYS) throw new Error(`The period can be at most ${MAX_DAYS} days (got ${days})`);
  }
  return params;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface FoundUser {
  id: string;
  email: string;
  status?: string;
}

/**
 * The id of `--user`: an id as it is, an email through the users list. The
 * list matches a part of an email or a name, so only the whole email counts.
 */
export async function resolveUser(value: string): Promise<string> {
  if (UUID.test(value)) return value;
  const email = value.toLowerCase();
  const near: string[] = [];
  let exact: FoundUser[] = [];
  for (let page = 1, pages = 1; page <= pages && exact.length === 0; page += 1) {
    const params = new URLSearchParams({ search: value, page: String(page), pageSize: '100' });
    const found = await getData<Page<FoundUser>>('/users', params, 'Failed to find the person');
    pages = found.totalPages;
    exact = found.items.filter((user) => user.email.toLowerCase() === email);
    near.push(...found.items.map((user) => user.email));
  }
  // A pending invitation can share its email with an account.
  const accounts = exact.filter((user) => user.status !== 'invited');
  if (accounts.length === 1) return accounts[0].id;
  if (accounts.length > 1) throw new Error(`Several people have the email "${value}". Give the id of one: app users list`);
  if (exact.length > 0) throw new Error(`${exact[0].email} is invited and has not signed in yet, so there is no usage`);
  if (near.length === 0) throw new Error(`No person matches "${value}"`);
  const shown = `${near.slice(0, 5).join(', ')}${near.length > 5 ? ` and ${near.length - 5} more` : ''}`;
  throw new Error(
    near.length === 1
      ? `No person has the email "${value}". Did you mean ${shown}?`
      : `Several people match "${value}": ${shown}. Give the whole email`
  );
}

/** The filters as query parameters. Everything is checked before the person is looked up. */
async function filterParams(options: FilterOptions): Promise<URLSearchParams> {
  // An unset variable in a script gives an empty value: it must not become "everyone".
  for (const name of ['user', 'feature', 'model'] as const) {
    if (options[name] !== undefined && options[name]?.trim() === '') throw new Error(`--${name} is empty`);
  }
  const params = periodParams(options);
  if (options.feature !== undefined) params.set('feature', parseEnum('--feature', options.feature, Object.keys(FEATURES)));
  if (options.model !== undefined) params.set('model', options.model);
  if (options.user !== undefined) params.set('userId', await resolveUser(options.user.trim()));
  return params;
}

// ─── Printing ────────────────────────────────────────────────────────────────

const count = (n: number): string => n.toLocaleString('en-US');
const row = (label: string, value: string): void => console.log(output.field(label.padEnd(16), value));

function inState(state: BudgetState, text: string): string {
  if (state === 'reached') return c.error(text);
  return state === 'warning' ? c.warning(text) : text;
}

function budgetText(budget: Pick<TokenBudget, 'used' | 'limit' | 'state'>): string {
  if (budget.limit === null) return `No daily limit (${count(budget.used)} tokens today)`;
  return inState(budget.state, `${count(budget.used)} of ${count(budget.limit)} tokens`);
}

/** A table as wide as its cells: the first `textColumns` columns to the left, numbers to the right. */
function table(columns: string[], rows: string[][], textColumns: number): void {
  const widths = columns.map((name, i) => Math.max(name.length, ...rows.map((cells) => visibleLength(cells[i]))));
  const align = (cells: string[]): string[] =>
    cells.map((cell, i) => {
      const gap = ' '.repeat(widths[i] - visibleLength(cell));
      return i < textColumns ? cell + gap : gap + cell;
    });
  output.tableHeader(align(columns), widths);
  for (const cells of rows) output.tableRow(align(cells), widths);
}

function section(title: string): void {
  output.blank();
  output.bold(title);
}

function printTotals(figures: UsageFigures): void {
  const { totals } = figures;
  section(`${figures.from} to ${figures.to} (UTC days)`);
  row('Total', `${count(totals.totalTokens)} tokens in ${count(totals.calls)} model ${totals.calls === 1 ? 'call' : 'calls'}`);
  row('Input', count(totals.inputTokens));
  row('Cached input', count(totals.cachedInputTokens));
  row('Output', count(totals.outputTokens));
  row('Reasoning', count(totals.reasoningTokens));
  row('Embeddings', count(totals.embeddingTokens));
  row('Period before', `${count(figures.previousTotalTokens)} tokens`);
  if (figures.historyStartsOn) output.dim(`No usage is recorded before ${figures.historyStartsOn}.`);
}

function printFeatures(title: string, features: UsageFigures['byFeature']): void {
  if (features.length === 0) return;
  section(title);
  table(
    ['FEATURE', 'CODE', 'CALLS', 'TOKENS'],
    features.map((f) => [FEATURES[f.feature] ?? f.feature, f.feature, count(f.calls), count(f.totalTokens)]),
    2
  );
  const uncounted = features.filter((f) => !f.countsTowardCap).map((f) => FEATURES[f.feature] ?? f.feature);
  if (uncounted.length > 0) output.dim(`Not counted toward caps: ${uncounted.join(', ')}`);
}

// ─── me ──────────────────────────────────────────────────────────────────────

export async function showMyUsage(options: PeriodOptions & { json?: boolean } = {}): Promise<void> {
  const usage = await getData<MyUsage>('/ai-usage/me', periodParams(options), 'Failed to read your AI usage');
  if (options.json) {
    console.log(JSON.stringify(usage, null, 2));
    return;
  }
  output.header('Your AI usage');
  row('Today', budgetText(usage.budget));
  row('Starts again', resetText(usage.budget.resetsAt));
  printTotals(usage);
  printFeatures('Top features', usage.byFeature.slice(0, TOP_FEATURES));
}

// ─── summary ─────────────────────────────────────────────────────────────────

function printPeople(people: Page<UsageUserRow>): void {
  if (people.items.length === 0) return;
  section('By person');
  table(
    ['PERSON', 'CALLS', 'TOKENS', 'TODAY', 'DAILY CAP'],
    people.items.map((p) => [
      p.email ?? 'No person',
      count(p.calls),
      count(p.totalTokens),
      // Calls without a person count toward no cap.
      p.userId === null ? '-' : inState(p.today.state, count(p.today.used)),
      p.userId === null ? '-' : p.today.limit === null ? 'No limit' : count(p.today.limit),
    ]),
    1
  );
  if (people.total > people.items.length) {
    output.dim(`The first ${people.items.length} of ${count(people.total)}, most tokens first. app ai-usage export has them all.`);
  }
}

export async function showSummary(options: FilterOptions & { json?: boolean } = {}): Promise<void> {
  const params = await filterParams(options);
  const summary = await getData<UsageSummary>('/ai-usage/summary', params, 'Failed to read the AI usage');
  if (options.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  // The people route takes no person, so with --user that person's budget stands in for the table.
  let people: Page<UsageUserRow> | null = null;
  if (!params.has('userId')) {
    const page = new URLSearchParams(params);
    page.set('pageSize', String(PEOPLE_SHOWN));
    people = await getData<Page<UsageUserRow>>('/ai-usage/users', page, 'Failed to read the AI usage by person');
  }

  const { person } = summary;
  output.header(person ? `AI usage ${GLYPHS.dot} ${person.email}` : 'AI usage');
  if (person) {
    row('Today', budgetText(person.budget));
    row('Starts again', resetText(person.budget.resetsAt));
    if (person.budget.limit !== null) row('Days at the cap', count(person.daysAtCap));
  } else {
    row('Active people', `${count(summary.activeUsers)} of ${count(summary.totalUsers)}`);
    row('Caps today', `${count(summary.capsToday.reached)} at their cap, ${count(summary.capsToday.warning)} near it`);
  }
  printTotals(summary);
  printFeatures('By feature', summary.byFeature);
  if (summary.byModel.length > 0) {
    section('By model');
    table(
      ['MODEL', 'PROVIDER', 'KIND', 'CALLS', 'TOKENS'],
      summary.byModel.map((m) => [m.displayName ?? m.model, m.providerName ?? m.provider, m.kind, count(m.calls), count(m.totalTokens)]),
      3
    );
  }
  if (people) printPeople(people);
}

// ─── export ──────────────────────────────────────────────────────────────────

export interface ExportOptions extends FilterOptions {
  detail?: string;
  format?: string;
  out?: string;
  force?: boolean;
}

export async function exportUsage(options: ExportOptions = {}): Promise<{ path: string | null }> {
  const detail = parseEnum('--detail', options.detail ?? 'daily', DETAILS);
  const format = resolveFormat(options.format, options.out, FORMATS, 'csv');
  const toStdout = options.out === '-';
  const fallbackName = `knecta-ai-usage-${detail}.${format}`;
  // A named file is checked before the download, so a refused overwrite costs no request.
  if (!toStdout && options.out !== undefined) resolveTarget(options.out, fallbackName, options.force);
  const params = await filterParams(options);
  params.set('detail', detail);
  params.set('format', format);

  const response = await get('/ai-usage/export', params, 'Failed to export the AI usage');
  const bytes = Buffer.from(await response.arrayBuffer());
  const rows = headerNumber(response.headers, 'x-ai-usage-count');
  const total = headerNumber(response.headers, 'x-ai-usage-total');
  const known = (n: number | null): string => (n === null ? '?' : count(n));
  const cut =
    response.headers.get('x-ai-usage-truncated') === 'true'
      ? `The file holds the newest ${known(rows)} of ${known(total)} rows. Narrow the filters to get the rest.`
      : null;

  if (toStdout) {
    process.stdout.write(bytes);
    if (cut) output.warnStderr(cut);
    return { path: null };
  }
  const name = filenameFromDisposition(response.headers.get('content-disposition')) ?? fallbackName;
  const path = resolveTarget(options.out, name, options.force);
  writeFileSync(path, bytes);
  output.success(`Wrote ${path}`);
  output.keyValue('Rows', rows === null ? 'not reported' : count(rows));
  if (cut) output.warn(cut);
  return { path };
}

// ─── Commander ───────────────────────────────────────────────────────────────

function action<T>(fn: (options: T) => Promise<unknown>): (options: T) => Promise<void> {
  return async (options) => {
    try {
      await fn(options);
    } catch (error) {
      // stderr: stdout may be carrying JSON or a file.
      output.errorStderr((error as Error).message);
      process.exit(1);
    }
  };
}

function withPeriod(cmd: Command): Command {
  return cmd
    .option('--from <day>', 'First day, UTC, YYYY-MM-DD (default: 30 days ending today)')
    .option('--to <day>', 'Last day, included, UTC, YYYY-MM-DD (default: today)');
}

function withFilters(cmd: Command): Command {
  return withPeriod(cmd)
    .option('--user <email or id>', 'Only this person (an email also needs users:read)')
    .option('--feature <code>', `Only this feature: ${Object.keys(FEATURES).join(', ')}`)
    .option('--model <name>', 'Only this model (the exact name)');
}

export function registerAiUsageCommands(program: Command): void {
  const cmd = program
    .command('ai-usage')
    .description('Tokens used by AI: your own (me), or everyone (summary and export: ai_usage:read)');

  withPeriod(cmd.command('me').description('Your tokens today, your daily cap and your totals'))
    .option('--json', 'Print the data the API returned')
    .action(action(showMyUsage));

  withFilters(cmd.command('summary').description('Totals by token type, feature, model and person (administrator)'))
    .option('--json', 'Print the data the API returned (without the list of people)')
    .action(action(showSummary));

  withFilters(cmd.command('export').description('Save the figures as a CSV or JSON file (administrator)'))
    .option('--detail <detail>', `One row per person and day, also per feature and model, or per call: ${DETAILS.join(', ')}`, 'daily')
    .option('--format <format>', 'csv or json (default csv; json when --out ends in .json)')
    .option('--out <file>', 'File to write (default: the name the API gives, in the current directory; "-" writes to stdout)')
    .option('--force', 'Overwrite the file when it exists')
    .action(action(exportUsage));
}
