import { Command } from 'commander';
import { apiRequest } from '../lib/api-client.js';
import { GLYPHS, stripAnsi, visibleLength } from '../utils/brand.js';
import * as output from '../utils/output.js';
import { cliTimeOptions, formatCliTime, timeZoneLabel } from '../utils/time.js';

/**
 * `app history …`: the change history of a semantic model or of the business
 * layer of an ontology, from the command line (CH.16, #1177;
 * docs/specs/CHANGE-HISTORY.md). Both commands print what the API returns and
 * change nothing: restore and pin are done in the web app.
 *
 * - `list` prints the versions, newest first.
 * - `show` prints one version with its changed and affected elements.
 *
 * Every function throws on a usage or API error; the Commander action prints
 * it on stderr (stdout may carry JSON) and exits 2.
 */

/** Versions one `list` can print. */
export const MAX_LIST = 1000;
/** Elements one `show` can print; a version can hold 5,000 and more. */
export const MAX_ELEMENTS = 2000;
/** The largest pages the API gives. */
const LIST_PAGE = 100;
const ELEMENT_PAGE = 200;

// ─── API shapes ──────────────────────────────────────────────────────────────

interface KindCounts {
  added: number;
  changed: number;
  removed: number;
  affected: number;
}

export interface HistoryVersion {
  version: number;
  action: string;
  createdAt: string;
  actor: { id: string; displayName: string | null } | null;
  counts: Record<string, KindCounts>;
  /** At most 3 elements; the affected ones when nothing was changed. */
  labels: Array<{ kind: string; key: string; fields: string[] }>;
  /** Added, changed and removed elements, without the affected ones. */
  elementCount: number;
  reason: string | null;
  fileName: string | null;
  restoredFromVersion: number | null;
  /** What `data_connected` connected, with the name it had then. */
  semanticModel?: { id: string; name: string } | { hidden: true } | null;
  /** The domains that the workbook of an `imported` version renamed, at most 3 of them; absent in an older API. */
  renamedDomains?: { total: number; domains: Array<{ from: string; to: string }> } | null;
  /** The notes and files of the generation context that changed; absent when none did, and in an older API. */
  contextChange?: Record<'notesAdded' | 'notesChanged' | 'notesRemoved' | 'filesAdded' | 'filesReplaced' | 'filesRemoved', number> | null;
  /** What the run of a `regenerated` version was asked for; absent in an older API. */
  regenerationScope?: string;
  current: boolean;
  pin: { name: string } | null;
  marks: string[];
  untrackedBefore: boolean;
  detailOmitted: boolean;
}

interface HistoryPage {
  items: HistoryVersion[];
  total: number;
  /** 0 for an ontology without a business layer. */
  currentVersion: number;
  historyStartsAt: string | null;
  /** 0: kept for good. */
  retentionDays: number;
}

interface UsedBy {
  verifiedQueries: number | null;
  concepts: number | null;
  metrics: number | null;
}

interface HistoryElement {
  kind: string;
  key: string;
  previousKey: string | null;
  change: string;
  fields: string[];
  affectedOnly: boolean;
  usedBy: UsedBy;
}

interface HistoryVersionDetail extends HistoryVersion {
  /** The nearest older version that is kept. */
  previousVersion: number | null;
  /** Its elements: the changed ones, then the affected ones. */
  items: HistoryElement[];
  total: number;
}

// ─── Options ─────────────────────────────────────────────────────────────────

export interface SubjectOptions {
  model?: string;
  ontology?: string;
}

interface Subject {
  name: 'model' | 'ontology';
  id: string;
  /** The path of its history. */
  path: string;
}

/** The one subject of the command. An unset variable in a script gives an empty id, which is refused. */
export function resolveSubject(options: SubjectOptions): Subject {
  for (const name of ['model', 'ontology'] as const) {
    if (options[name] !== undefined && options[name]?.trim() === '') throw new Error(`--${name} is empty`);
  }
  if ((options.model === undefined) === (options.ontology === undefined)) {
    throw new Error('Give one of --model <id> and --ontology <id>');
  }
  if (options.model !== undefined) {
    const id = options.model.trim();
    return { name: 'model', id, path: `/semantic-models/${encodeURIComponent(id)}/history` };
  }
  const id = (options.ontology as string).trim();
  return { name: 'ontology', id, path: `/ontologies/${encodeURIComponent(id)}/business/history` };
}

function positiveInteger(name: string, value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
    throw new Error(`${name} must be a whole number of 1 or more, not "${value}"`);
  }
  return Number(value);
}

export function parseLimit(value: string): number {
  const limit = positiveInteger('--limit', value);
  if (limit > MAX_LIST) throw new Error(`--limit can be at most ${count(MAX_LIST)}, not ${value}`);
  return limit;
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

async function failure(response: Response, subject: Subject, fallback: string): Promise<Error> {
  let body: { code?: string; message?: string | string[]; details?: { retryAfterSeconds?: number } } = {};
  try {
    body = ((await response.json()) as typeof body | null) ?? {};
  } catch {
    // not JSON
  }
  const message = Array.isArray(body.message) ? body.message.join('; ') : body.message;
  // An API older than the CLI answers a route it does not have with the framework's own 404.
  if (response.status === 404 && message?.startsWith('Cannot ')) {
    return new Error('This API has no change history yet. Update Knecta to use it');
  }
  if (response.status === 400 && message?.includes('uuid is expected')) {
    const what = subject.name === 'model' ? 'a semantic model' : 'an ontology';
    return new Error(`"${subject.id}" is not ${what} id. Copy the id from the address of its page`);
  }
  const wait = body.details?.retryAfterSeconds;
  if (response.status === 429 && wait) {
    return new Error(`Too many requests for the change history. Try again in ${plural(wait, 'second')}${body.code ? ` [${body.code}]` : ''}`);
  }
  const text = message || `${fallback} (HTTP ${response.status})`;
  return new Error(body.code ? `${text} [${body.code}]` : text);
}

async function getData<T>(subject: Subject, path: string, params: Record<string, string>, fallback: string): Promise<T> {
  const response = await apiRequest(`${subject.path}${path}?${new URLSearchParams(params)}`);
  if (!response.ok) throw await failure(response, subject, fallback);
  return ((await response.json()) as { data: T }).data;
}

// ─── Printing ────────────────────────────────────────────────────────────────

function count(n: number): string {
  return n.toLocaleString('en-US');
}

const plural = (n: number, one: string, many = `${one}s`): string => `${count(n)} ${n === 1 ? one : many}`;
const row = (label: string, value: string): void => console.log(output.field(label.padEnd(15), value));

/** A text a person wrote (a name, a reason, a file name), on one line and without terminal codes. */
function plain(text: string): string {
  // eslint-disable-next-line no-control-regex
  return stripAnsi(text).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
}

/** A code as words: `element_edited` → `Element edited`. */
function words(code: string): string {
  const text = plain(code).replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Who made a version. The API also gives no person for an account that was deleted. */
function who(version: HistoryVersion): string {
  if (!version.actor) return 'No person';
  return plain(version.actor.displayName ?? '') || 'No name';
}

/** The marks of the API, as the web app names them. */
export const MARKS: Record<string, string> = {
  before_import: 'Before import',
  before_restore: 'Before restore',
  ontology_build: 'Ontology built',
};

/** The chips of a version, as the web app names them. */
function markText(version: HistoryVersion): string {
  const parts: string[] = [];
  if (version.current) parts.push('Current');
  if (version.pin) {
    const name = plain(version.pin.name);
    parts.push(name ? `Pinned: ${name}` : 'Pinned');
  }
  parts.push(...version.marks.map((mark) => MARKS[mark] ?? words(mark)));
  if (version.untrackedBefore) parts.push('Unrecorded change before');
  return parts.join(', ');
}

/** "; renamed the domain Sales to Selling", or nothing. */
function renamedText(renamed: HistoryVersion['renamedDomains']): string {
  if (!renamed || renamed.domains.length === 0) return '';
  const { total, domains } = renamed;
  const more = Math.max(0, total - domains.length);
  const names = domains.map(({ from, to }) => `${plain(from)} to ${plain(to)}`).join(', ');
  return `; renamed the domain${total === 1 ? '' : 's'} ${names}${more > 0 ? ` and ${count(more)} more` : ''}`;
}

/** ": 1 note added, 2 files replaced", or nothing. */
function contextText(change: HistoryVersion['contextChange']): string {
  if (!change) return '';
  const parts = ([
    [change.notesAdded, 'note', 'added'],
    [change.notesChanged, 'note', 'changed'],
    [change.notesRemoved, 'note', 'removed'],
    [change.filesAdded, 'file', 'added'],
    [change.filesReplaced, 'file', 'replaced'],
    [change.filesRemoved, 'file', 'removed'],
  ] as const).filter(([n]) => n > 0).map(([n, noun, done]) => `${plural(n, noun)} ${done}`);
  return parts.length === 0 ? '' : `: ${parts.join(', ')}`;
}

function actionText(version: HistoryVersion): string {
  const model = version.semanticModel;
  if (model) return 'hidden' in model ? `${words(version.action)}: a semantic model you have no access to` : `${words(version.action)}: ${plain(model.name)}`;
  if (version.action === 'context_updated') return `${words(version.action)}${contextText(version.contextChange)}`;
  if (version.regenerationScope === 'context_change') return `${words(version.action)}: what a changed context affects`;
  const from = version.restoredFromVersion;
  return from === null ? `${words(version.action)}${renamedText(version.renamedDomains)}` : `${words(version.action)} from version ${from}`;
}

/** The named elements and how many more there are. A version that changed none names those it affected, and says so. */
function labelText(version: HistoryVersion): string {
  const { labels, elementCount } = version;
  const affected = Object.values(version.counts).reduce((sum, of) => sum + of.affected, 0);
  const total = elementCount || affected;
  if (total === 0) return '-';
  const more = Math.max(0, total - labels.length);
  const names = labels.map((label) => plain(label.key)).join(', ');
  const text = labels.length === 0 ? plural(total, 'element') : `${names}${more > 0 ? ` and ${count(more)} more` : ''}`;
  return elementCount === 0 ? `${text} (affected)` : text;
}

/** "metric: 1 changed, 1 affected; field: 2 added", without the zeros. */
function countsText(counts: HistoryVersion['counts']): string {
  const kinds = Object.entries(counts).flatMap(([kind, of]) => {
    const parts = (['added', 'changed', 'removed', 'affected'] as const).filter((name) => of[name]).map((name) => `${count(of[name])} ${name}`);
    return parts.length === 0 ? [] : [`${words(kind).toLowerCase()}: ${parts.join(', ')}`];
  });
  return kinds.length === 0 ? '-' : kinds.join('; ');
}

/** What uses an element today, without the zeros. A count the API does not know is named, never shown as 0. */
function usedByText(usedBy: UsedBy): string {
  const names = [
    ['metrics', 'metric', 'metrics'],
    ['verifiedQueries', 'verified query', 'verified queries'],
    ['concepts', 'concept', 'concepts'],
  ] as const;
  const known = names.flatMap(([key, one, many]) => {
    const n = usedBy[key];
    return n ? [plural(n, one, many)] : [];
  });
  const unknown = names.filter(([key]) => usedBy[key] === null);
  if (unknown.length === names.length) return 'Not known';
  return [...known, ...unknown.map(([, , many]) => `${many} not known`)].join(', ') || '-';
}

/** A table as wide as its cells. */
function table(columns: string[], rows: string[][]): void {
  const widths = columns.map((name, i) => Math.max(name.length, ...rows.map((cells) => visibleLength(cells[i]))));
  const pad = (cells: string[]): string[] => cells.map((cell, i) => cell + ' '.repeat(widths[i] - visibleLength(cell)));
  output.tableHeader(pad(columns), widths);
  for (const cells of rows) output.tableRow(pad(cells), widths);
}

// ─── list ────────────────────────────────────────────────────────────────────

export async function listVersions(options: SubjectOptions & { limit?: number; json?: boolean }): Promise<void> {
  const subject = resolveSubject(options);
  const limit = options.limit ?? 25;
  const pageSize = Math.min(limit, LIST_PAGE);
  // By version number: a version written while the pages are read moves the later ones.
  const found = new Map<number, HistoryVersion>();
  let first: HistoryPage | undefined;
  for (let page = 1; found.size < limit; page += 1) {
    const params = { page: String(page), pageSize: String(pageSize) };
    const answer = await getData<HistoryPage>(subject, '', params, 'Failed to read the change history');
    first ??= answer;
    for (const item of answer.items) found.set(item.version, item);
    if (answer.items.length < pageSize || page * pageSize >= answer.total) break;
  }
  const { total, currentVersion, historyStartsAt, retentionDays } = first as HistoryPage;
  const items = [...found.values()].slice(0, limit);
  if (options.json) {
    console.log(JSON.stringify({ items, total, currentVersion, historyStartsAt, retentionDays }, null, 2));
    return;
  }

  output.header(`Change history ${GLYPHS.dot} ${subject.name === 'model' ? 'semantic model' : 'business layer'}`);
  if (currentVersion === 0) {
    output.dim('This ontology has no business layer yet.');
    return;
  }
  const time = await cliTimeOptions();
  row('Current version', String(currentVersion));
  row('Starts', formatCliTime(historyStartsAt, time));
  row('Kept for', retentionDays === 0 ? 'No limit' : plural(retentionDays, 'day'));
  output.blank();
  if (items.length === 0) {
    output.dim('No versions are recorded.');
    return;
  }
  table(
    ['VERSION', `TIME (${timeZoneLabel(time)})`, 'PERSON', 'ACTION', 'ELEMENTS', 'MARKS'],
    items.map((v) => [String(v.version), formatCliTime(v.createdAt, { ...time, label: false }), who(v), actionText(v), labelText(v), markText(v)])
  );
  if (total > items.length) {
    output.dim(`The newest ${count(items.length)} of ${count(total)} versions.${limit < MAX_LIST ? ' Use --limit to list more.' : ''}`);
  }
}

// ─── show ────────────────────────────────────────────────────────────────────

/** One version with its elements, up to {@link MAX_ELEMENTS}; `total` counts them all. */
async function readVersion(subject: Subject, version: number): Promise<HistoryVersionDetail> {
  let detail: HistoryVersionDetail | undefined;
  const items: HistoryElement[] = [];
  for (let page = 1; items.length < MAX_ELEMENTS; page += 1) {
    const params = { page: String(page), pageSize: String(ELEMENT_PAGE) };
    const answer = await getData<HistoryVersionDetail>(subject, `/${version}`, params, `Failed to read version ${version}`);
    detail ??= answer;
    items.push(...answer.items);
    if (answer.items.length === 0 || items.length >= answer.total) break;
  }
  // The pages are put together here: the page fields of the first one no longer hold.
  const { page: _page, pageSize: _pageSize, totalPages: _totalPages, ...rest } = detail as HistoryVersionDetail & Record<string, unknown>;
  return { ...rest, items };
}

function printElements(title: string, elements: HistoryElement[]): void {
  if (elements.length === 0) return;
  output.blank();
  output.bold(`${title} (${count(elements.length)})`);
  table(
    ['CHANGE', 'KIND', 'ELEMENT', 'WHAT', 'USED BY'],
    elements.map((e) => [
      e.affectedOnly ? 'Affected' : words(e.change),
      words(e.kind),
      `${plain(e.key)}${e.previousKey && e.previousKey !== e.key ? ` (was ${plain(e.previousKey)})` : ''}`,
      e.fields.map((field) => words(field).toLowerCase()).join(', ') || '-',
      usedByText(e.usedBy),
    ])
  );
}

export async function showVersion(version: number, options: SubjectOptions & { json?: boolean }): Promise<void> {
  const subject = resolveSubject(options);
  const detail = await readVersion(subject, version);
  const { items, total } = detail;
  const more = total > items.length;
  const cut = `Only the first ${count(items.length)} of ${count(total)} elements are included. Open the version in the web app to see them all.`;
  if (options.json) {
    console.log(JSON.stringify(detail, null, 2));
    if (more) output.warnStderr(cut);
    return;
  }

  output.header(`Version ${detail.version} ${GLYPHS.dot} ${actionText(detail)}`);
  row('Time', formatCliTime(detail.createdAt, await cliTimeOptions()));
  row('Person', who(detail));
  row('Changes', countsText(detail.counts));
  if (detail.reason) row('Reason', plain(detail.reason));
  if (detail.fileName) row('File', plain(detail.fileName));
  row('Version before', String(detail.previousVersion ?? 'None kept'));
  const marks = markText(detail);
  if (marks) row('Marks', marks);
  if (detail.untrackedBefore) {
    output.warn('A change made before this version was not recorded, so its elements can include that change.');
  }
  if (detail.detailOmitted) {
    output.dim('This version touched too many elements to record one by one. They are worked out from its full copies.');
  }

  printElements('Changed', items.filter((e) => !e.affectedOnly));
  printElements('Affected, not changed', items.filter((e) => e.affectedOnly));
  output.blank();
  if (items.length === 0) output.dim('No elements are recorded for this version.');
  else output.dim('Add --json for each element before and after.');
  if (more) output.warn(cut);
}

// ─── Commander ───────────────────────────────────────────────────────────────

function action<A extends unknown[]>(fn: (...args: A) => Promise<unknown>): (...args: A) => Promise<void> {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (error) {
      // stderr: stdout may be carrying JSON.
      output.errorStderr((error as Error).message);
      process.exit(2);
    }
  };
}

function withSubject(cmd: Command): Command {
  return cmd
    .option('--model <id>', 'Semantic model id (needs semantic_models:read)')
    .option('--ontology <id>', 'Ontology id, for its business layer (needs ontologies:read)')
    .option('--json', 'Output as JSON');
}

export function registerHistoryCommands(program: Command): void {
  const cmd = program
    .command('history')
    .description('Change history of a semantic model or of the business layer of an ontology (read-only)')
    // Usage errors exit 2, as every other error of these commands. Subcommands inherit it.
    .exitOverride((error) => process.exit(error.exitCode === 0 ? 0 : 2));

  withSubject(cmd.command('list').description('List the versions, newest first'))
    .option('--limit <n>', `How many to list, at most ${MAX_LIST}`, '25')
    .action(
      action((options: SubjectOptions & { limit: string; json?: boolean }) =>
        listVersions({ ...options, limit: parseLimit(options.limit) })
      )
    );

  withSubject(cmd.command('show <version>').description('Show one version: its changed and affected elements'))
    .action(
      action((version: string, options: SubjectOptions & { json?: boolean }) =>
        showVersion(positiveInteger('<version>', version), options)
      )
    );
}
