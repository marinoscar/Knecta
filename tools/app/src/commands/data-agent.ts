import { existsSync, writeFileSync } from 'fs';
import { basename, extname, resolve } from 'path';
import { Command } from 'commander';
import { apiRequest } from '../lib/api-client.js';
import { GLYPHS, c } from '../utils/brand.js';
import * as output from '../utils/output.js';
import { cliTimeOptions, formatCliTime, localTimeOptions, timeZoneLabel, type CliTimeOptions } from '../utils/time.js';

/**
 * `app data-agent diagnostics …`: Data Agent diagnostics from the command
 * line (DIAG.7, #521; epic #514). Every command calls the API and prints or
 * writes what it returns: the CLI computes nothing.
 *
 * - `show` and `chat` use the owner routes (`data_agent:read`, own chats).
 * - `list`, `export` and `show --ontology` use the administrator routes
 *   (`data_agent:diagnostics`).
 *
 * The default level is `shareable` (redacted). `full` prints a notice first,
 * never a prompt, so a script does not hang. When a document goes to stdout
 * (a terminal print or `--out -`), notices and errors go to stderr.
 *
 * Every function throws on an API error; the Commander action prints it and
 * exits 1.
 */

// ─── Enumerations (the codes the API accepts) ───────────────────────────────

export const LEVELS = ['shareable', 'full'] as const;
export type Level = (typeof LEVELS)[number];

export const MESSAGE_FORMATS = ['json', 'md'] as const;
export const CHAT_FORMATS = ['json', 'jsonl', 'md'] as const;
export const EXPORT_FORMATS = ['jsonl', 'md'] as const;
export type FileFormat = (typeof CHAT_FORMATS)[number];

export const OUTCOMES = ['answer', 'clarification', 'cannot_answer', 'error', 'stopped'] as const;
export const MODES = ['standard', 'deep_research'] as const;
export const RATINGS = ['up', 'down', 'none'] as const;
export const SIGNALS = [
  'repair_used',
  'fallback_taken',
  'stream_fallback',
  'llm_retry',
  'llm_timeout',
  'degenerate_output',
  'slow_call',
  'result_truncated',
  'guard_fired',
  'check_inconclusive',
  'clarification_asked',
  'cannot_answer',
  'budget_exhausted',
  'submit_rejected',
] as const;

export const FULL_LEVEL_WARNING = 'A full bundle can hold data values. Keep it inside your deployment.';

const OWNER_PERMISSION = 'data_agent:read';
const ADMIN_PERMISSION = 'data_agent:diagnostics';

// ─── API shapes ──────────────────────────────────────────────────────────────

export interface DiagnosticsSummary {
  messageId: string;
  chatId: string;
  userId: string;
  createdAt: string;
  mode: string;
  outcome: string;
  status: string;
  tier: string | null;
  durationMs: number | null;
  llmCalls: number | null;
  costUsd: number | null;
  rating: 'up' | 'down' | null;
  reviewRequested: boolean;
  signals: string[];
}

export interface DiagnosticsSummaryPage {
  items: DiagnosticsSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface DiagnosticsFilters {
  from?: string;
  to?: string;
  outcome?: string;
  mode?: string;
  rating?: string;
  signal?: string;
  user?: string;
}

// ─── Option parsing ──────────────────────────────────────────────────────────

/** `value` when it is one of `allowed`; otherwise an error that lists them. */
export function parseEnum<T extends string>(name: string, value: string, allowed: readonly T[]): T {
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`${name} must be one of: ${allowed.join(', ')} (got "${value}")`);
}

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ZONED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * A `--from` or `--to` value as the ISO 8601 instant the API takes. A plain
 * date `YYYY-MM-DD` is midnight UTC of that day; anything else must already be
 * an ISO 8601 date and time with a zone.
 */
export function parseInstant(name: string, value: string): string {
  const candidate = PLAIN_DATE.test(value) ? `${value}T00:00:00.000Z` : value;
  if (!ZONED_INSTANT.test(candidate) || Number.isNaN(Date.parse(candidate))) {
    throw new Error(
      `${name} must be a date (YYYY-MM-DD, midnight UTC) or an ISO 8601 date and time with a zone, ` +
        `for example 2026-01-31T08:00:00Z (got "${value}")`
    );
  }
  // A day that does not exist (2026-02-31) parses in some engines by rolling over: refuse it.
  if (PLAIN_DATE.test(value) && new Date(candidate).toISOString().slice(0, 10) !== value) {
    throw new Error(`${name} is not a date that exists (got "${value}")`);
  }
  return candidate;
}

export function parsePositiveInt(name: string, value: string | number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number of 1 or more (got "${value}")`);
  return n;
}

/** The filters as query parameters, each validated against the API's codes. */
export function buildFilterParams(filters: DiagnosticsFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.from) params.set('from', parseInstant('--from', filters.from));
  if (filters.to) params.set('to', parseInstant('--to', filters.to));
  if (filters.outcome) params.set('outcome', parseEnum('--outcome', filters.outcome, OUTCOMES));
  if (filters.mode) params.set('mode', parseEnum('--mode', filters.mode, MODES));
  if (filters.rating) params.set('rating', parseEnum('--rating', filters.rating, RATINGS));
  if (filters.signal) params.set('signal', parseEnum('--signal', filters.signal, SIGNALS));
  if (filters.user) params.set('userId', filters.user);
  return params;
}

/**
 * The format of a download: `--format` when given, else the extension of
 * `--out` when it is one the route offers, else `fallback`.
 */
export function resolveFormat<T extends string>(
  format: string | undefined,
  out: string | undefined,
  allowed: readonly T[],
  fallback: T
): T {
  if (format !== undefined) return parseEnum('--format', format, allowed);
  if (out && out !== '-') {
    const ext = extname(out).slice(1).toLowerCase();
    if ((allowed as readonly string[]).includes(ext)) return ext as T;
  }
  return fallback;
}

export function resolveLevel(level: string | undefined): Level {
  return level === undefined ? 'shareable' : parseEnum('--level', level, LEVELS);
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

interface ErrorBody {
  code?: string;
  message?: string | string[];
}

/** The short message of a failed call, per status. */
export async function failure(response: Response, permission: string, fallback: string): Promise<Error> {
  if (response.status === 404) return new Error('Diagnostics are switched off or the id was not found.');
  if (response.status === 403) return new Error(`Not allowed. This needs the ${permission} permission.`);
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'));
    return new Error(
      Number.isFinite(seconds) && seconds > 0
        ? `Too many downloads. Try again in ${Math.ceil(seconds)} seconds.`
        : 'Too many downloads. Try again later.'
    );
  }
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

/** The file name of an attachment, without any directory part; null when the header has none. */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header);
  if (!match) return null;
  const name = basename(match[1].trim().replace(/\\/g, '/'));
  return name && name !== '.' && name !== '..' ? name : null;
}

interface Download {
  text: string;
  filename: string | null;
  headers: Headers;
}

async function download(path: string, permission: string, fallback: string): Promise<Download> {
  const response = await apiRequest(path);
  if (!response.ok) throw await failure(response, permission, fallback);
  return {
    text: await response.text(),
    filename: filenameFromDisposition(response.headers.get('content-disposition')),
    headers: response.headers,
  };
}

const enc = encodeURIComponent;

// ─── Writing ─────────────────────────────────────────────────────────────────

export interface WriteOptions {
  out?: string;
  force?: boolean;
}

/** The absolute path to write, refused when the file exists and `--force` is not set. */
export function resolveTarget(out: string | undefined, defaultName: string, force = false): string {
  const path = resolve(out ?? defaultName);
  if (!force && existsSync(path)) throw new Error(`${path} already exists. Use --force to overwrite it.`);
  return path;
}

function warnFull(level: Level, toStdout: boolean): void {
  if (level !== 'full') return;
  // stdout carries the document: keep the notice out of it.
  if (toStdout) output.warnStderr(FULL_LEVEL_WARNING);
  else output.warn(FULL_LEVEL_WARNING);
}

function writeStdout(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

// ─── show and chat (one answer, one chat) ────────────────────────────────────

export interface ShowOptions extends WriteOptions {
  format?: string;
  level?: string;
  /** Use the administrator route of this ontology (another user's answer). */
  ontology?: string;
}

export interface DocumentResult {
  path: string | null;
  bytes: number;
  format: FileFormat;
  level: Level;
}

async function deliverDocument(
  path: string,
  permission: string,
  fallback: string,
  format: FileFormat,
  level: Level,
  options: WriteOptions
): Promise<DocumentResult> {
  const toStdout = options.out === undefined || options.out === '-';
  // Check the target before the download, so a refused overwrite costs no request.
  const target = toStdout ? null : resolveTarget(options.out, '', options.force);
  warnFull(level, toStdout);
  const file = await download(path, permission, fallback);
  const bytes = Buffer.byteLength(file.text);
  if (target === null) {
    writeStdout(file.text);
    return { path: null, bytes, format, level };
  }
  writeFileSync(target, file.text);
  output.success(`Wrote ${target}`);
  return { path: target, bytes, format, level };
}

/** The diagnostics of one answer: printed, or written with `--out`. */
export function showDiagnostics(chatId: string, messageId: string, options: ShowOptions = {}): Promise<DocumentResult> {
  const format = resolveFormat(options.format, options.out, MESSAGE_FORMATS, 'md');
  const level = resolveLevel(options.level);
  const query = `?format=${format}&level=${level}`;
  return options.ontology
    ? deliverDocument(
        `/ontologies/${enc(options.ontology)}/diagnostics/${enc(messageId)}${query}`,
        ADMIN_PERMISSION,
        'Failed to read the diagnostics',
        format,
        level,
        options
      )
    : deliverDocument(
        `/data-agent/chats/${enc(chatId)}/messages/${enc(messageId)}/diagnostics${query}`,
        OWNER_PERMISSION,
        'Failed to read the diagnostics',
        format,
        level,
        options
      );
}

/** The diagnostics of every answer of one of your chats. */
export function chatDiagnostics(chatId: string, options: Omit<ShowOptions, 'ontology'> = {}): Promise<DocumentResult> {
  const format = resolveFormat(options.format, options.out, CHAT_FORMATS, 'md');
  const level = resolveLevel(options.level);
  return deliverDocument(
    `/data-agent/chats/${enc(chatId)}/diagnostics?format=${format}&level=${level}`,
    OWNER_PERMISSION,
    'Failed to read the chat diagnostics',
    format,
    level,
    options
  );
}

// ─── list ────────────────────────────────────────────────────────────────────

const usd = (v: number | null | undefined): string => (v == null ? '-' : `$${v.toFixed(v < 1 ? 4 : 2)}`);
const secs = (ms: number | null | undefined): string => (ms == null ? '-' : `${(ms / 1000).toFixed(1)}s`);
function outcomeText(outcome: string, width: number): string {
  const padded = outcome.padEnd(width);
  switch (outcome) {
    case 'answer':
      return c.success(padded);
    case 'error':
      return c.error(padded);
    case 'clarification':
    case 'cannot_answer':
      return c.warning(padded);
    default:
      return padded;
  }
}

function shortUser(id: string): string {
  return id.length > USER_ID_SHOWN ? `${id.slice(0, USER_ID_SHOWN)}${GLYPHS.ellipsis}` : id;
}

function ratingText(item: Pick<DiagnosticsSummary, 'rating' | 'reviewRequested'>, width: number): string {
  const text = `${item.rating ?? '-'}${item.reviewRequested ? REVIEW_MARK : ''}`.padEnd(width);
  if (item.rating === 'down') return c.error(text);
  if (item.rating === 'up') return c.success(text);
  return text;
}

/** After the rating of an answer whose user asked for a review. */
const REVIEW_MARK = '*';
/** Characters of the user id shown in the table; `--json` has the whole id. */
const USER_ID_SHOWN = 8;
const LIST_WIDTHS = [USER_ID_SHOWN + 1, 13, 13, 10, 8, 5, 8, 6, 36];
const LIST_COLUMNS = ['USER', 'MODE', 'OUTCOME', 'TIER', 'DURATION', 'CALLS', 'COST', 'RATING', 'MESSAGE', 'SIGNALS'];

/** The summaries of a page as a table. Prints what the API returned; computes nothing. */
export function printSummaryPage(
  page: DiagnosticsSummaryPage,
  ontologyId: string,
  time: CliTimeOptions = localTimeOptions()
): void {
  output.header(`Diagnostics ${GLYPHS.dot} ontology ${ontologyId}`);
  output.blank();
  if (page.items.length === 0) {
    output.info('No answers match');
    return;
  }
  const timeColumn = `TIME (${timeZoneLabel(time)})`;
  const widths = [Math.max(17, timeColumn.length), ...LIST_WIDTHS, 20];
  output.tableHeader([timeColumn, ...LIST_COLUMNS], widths);
  for (const item of page.items) {
    output.tableRow(
      [
        formatCliTime(item.createdAt, { ...time, label: false }),
        shortUser(item.userId),
        item.mode,
        outcomeText(item.outcome, widths[3]),
        item.tier ?? '-',
        secs(item.durationMs),
        item.llmCalls == null ? '-' : String(item.llmCalls),
        usd(item.costUsd),
        ratingText(item, widths[8]),
        item.messageId,
        item.signals.length > 0 ? item.signals.join(', ') : c.dim('-'),
      ],
      widths
    );
  }
  output.blank();
  output.dim(`${page.items.length} of ${page.total} answers ${GLYPHS.dot} page ${page.page} of ${Math.max(1, page.totalPages)}`);
  if (page.items.some((item) => item.reviewRequested)) output.dim(`${REVIEW_MARK} the user asked for a review`);
  output.dim('User ids are shortened; --json prints them whole.');
}

export interface ListOptions extends DiagnosticsFilters {
  ontology: string;
  page?: string | number;
  pageSize?: string | number;
  json?: boolean;
}

export async function listDiagnostics(options: ListOptions): Promise<DiagnosticsSummaryPage> {
  const params = buildFilterParams(options);
  if (options.page !== undefined) params.set('page', String(parsePositiveInt('--page', options.page)));
  if (options.pageSize !== undefined) params.set('pageSize', String(parsePositiveInt('--page-size', options.pageSize)));
  const query = params.toString();
  const response = await apiRequest(`/ontologies/${enc(options.ontology)}/diagnostics${query ? `?${query}` : ''}`);
  if (!response.ok) throw await failure(response, ADMIN_PERMISSION, 'Failed to list the diagnostics');
  const body = (await response.json()) as { data?: DiagnosticsSummaryPage };
  const page = (body && typeof body === 'object' && 'data' in body ? body.data : body) as DiagnosticsSummaryPage;
  if (options.json) console.log(JSON.stringify(page, null, 2));
  else printSummaryPage(page, options.ontology, await cliTimeOptions());
  return page;
}

// ─── export ──────────────────────────────────────────────────────────────────

export interface ExportOptions extends DiagnosticsFilters, WriteOptions {
  ontology: string;
  format?: string;
  level?: string;
}

export interface ExportResult {
  path: string | null;
  bytes: number;
  /** Answers in the file (`X-Diagnostics-Count`), null when the header is absent. */
  count: number | null;
  /** Answers that match the filters (`X-Diagnostics-Total`). */
  total: number | null;
  truncated: boolean;
}

/** The notice of an export that holds fewer answers than match. */
export function truncationNotice(count: number | null, total: number | null): string {
  return `Exported the newest ${count ?? '?'} of ${total ?? '?'} answers. Narrow the filters to get the rest.`;
}

export function headerNumber(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** What an export wrote: the path, the number of answers and the truncation notice. */
export function reportExport(result: ExportResult): void {
  // With `--out -` stdout is the file: say only what must be said, on stderr.
  if (result.path === null) {
    if (result.truncated) output.warnStderr(truncationNotice(result.count, result.total));
    return;
  }
  output.success(`Wrote ${result.path}`);
  output.keyValue('Answers', result.count == null ? 'not reported' : String(result.count));
  if (result.truncated) output.warn(truncationNotice(result.count, result.total));
}

export async function exportDiagnostics(options: ExportOptions): Promise<ExportResult> {
  const format = resolveFormat(options.format, options.out, EXPORT_FORMATS, 'jsonl');
  const level = resolveLevel(options.level);
  const params = buildFilterParams(options);
  params.set('format', format);
  params.set('level', level);
  const toStdout = options.out === '-';
  const defaultName = `diagnostics-ontology-${options.ontology}-${level}.${format}`;
  // A named file is checked before the download, so a refused overwrite costs no request.
  if (!toStdout && options.out !== undefined) resolveTarget(options.out, defaultName, options.force);
  warnFull(level, toStdout);

  const file = await download(
    `/ontologies/${enc(options.ontology)}/diagnostics/export?${params.toString()}`,
    ADMIN_PERMISSION,
    'Failed to export the diagnostics'
  );
  const result: ExportResult = {
    path: null,
    bytes: Buffer.byteLength(file.text),
    count: headerNumber(file.headers, 'x-diagnostics-count'),
    total: headerNumber(file.headers, 'x-diagnostics-total'),
    truncated: file.headers.get('x-diagnostics-truncated') === 'true',
  };
  if (toStdout) {
    process.stdout.write(file.text);
  } else {
    result.path = resolveTarget(options.out, file.filename ?? defaultName, options.force);
    writeFileSync(result.path, file.text);
  }
  reportExport(result);
  return result;
}

// ─── Commander ───────────────────────────────────────────────────────────────

function action<A extends unknown[]>(fn: (...args: A) => Promise<unknown>): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (error) {
      // stderr: stdout may be carrying a document or a file.
      output.errorStderr((error as Error).message);
      process.exit(1);
    }
  };
}

const DATE_HELP = 'a date YYYY-MM-DD (midnight UTC) or an ISO 8601 date and time with a zone';

function withFilters(cmd: Command): Command {
  return cmd
    .option('--from <when>', `Answers created at or after this time: ${DATE_HELP}`)
    .option('--to <when>', `Answers created before this time (exclusive): ${DATE_HELP}`)
    .option('--outcome <outcome>', `Outcome: ${OUTCOMES.join(', ')}`)
    .option('--mode <mode>', `Mode: ${MODES.join(', ')}`)
    .option('--rating <rating>', `Feedback: ${RATINGS.join(', ')} (none: no feedback)`)
    .option('--signal <code>', `Signal: ${SIGNALS.join(', ')}`)
    .option('--user <id>', 'Only the answers in chats of this user (user id)');
}

const LEVEL_HELP = 'shareable (redacted, default) or full (the stored record: can hold data values)';

export function registerDataAgentCommands(program: Command): void {
  const dataAgent = program.command('data-agent').description('Data Agent tools');

  const cmd = dataAgent
    .command('diagnostics')
    .description(
      'Diagnostics of Data Agent answers (own chats: data_agent:read; list, export and --ontology: data_agent:diagnostics)'
    );

  cmd
    .command('show')
    .description('Diagnostics of one answer: printed as Markdown, or written with --out')
    .argument('<chatId>', 'Chat id (with --ontology and a single argument: the message id)')
    .argument('[messageId]', 'Id of the assistant message')
    .option('--format <format>', 'json or md (default md; json when --out ends in .json)')
    .option('--level <level>', LEVEL_HELP)
    .option('--out <file>', 'Write to this file instead of printing ("-" prints)')
    .option('--force', 'Overwrite the file when it exists')
    .option('--ontology <id>', "Use the administrator route of this ontology (another user's answer)")
    .action(
      action((first: string, second: string | undefined, options: ShowOptions) => {
        if (second === undefined && !options.ontology) throw new Error('Give the chat id and the message id.');
        return showDiagnostics(second === undefined ? '' : first, second ?? first, options);
      })
    );

  cmd
    .command('chat')
    .description('Diagnostics of every answer of one of your chats')
    .argument('<chatId>', 'Chat id')
    .option('--format <format>', 'json, jsonl or md (default md; taken from the extension of --out when it is one of them)')
    .option('--level <level>', LEVEL_HELP)
    .option('--out <file>', 'Write to this file instead of printing ("-" prints)')
    .option('--force', 'Overwrite the file when it exists')
    .action(action((chatId: string, options: ShowOptions) => chatDiagnostics(chatId, options)));

  withFilters(
    cmd
      .command('list')
      .description('Summaries of the answers of an ontology, newest first (administrator)')
      .requiredOption('--ontology <id>', 'Ontology id')
  )
    .option('--page <n>', 'Page (default 1)')
    .option('--page-size <n>', 'Answers per page (default 50, at most 100)')
    .option('--json', 'Print the data the API returned')
    .action(action((options: ListOptions) => listDiagnostics(options)));

  withFilters(
    cmd
      .command('export')
      .description('Write the diagnostics of the matching answers to a file (administrator)')
      .requiredOption('--ontology <id>', 'Ontology id')
  )
    .option('--format <format>', 'jsonl or md (default jsonl; md when --out ends in .md)')
    .option('--level <level>', LEVEL_HELP)
    .option('--out <file>', 'File to write (default: the name the API gives, in the current directory; "-" writes to stdout)')
    .option('--force', 'Overwrite the file when it exists')
    .action(action((options: ExportOptions) => exportDiagnostics(options)));
}
