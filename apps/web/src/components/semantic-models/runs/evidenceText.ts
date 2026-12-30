// Every word of the run report about what the agent read: views and SQL files (#1347), query
// history (#1349) and the context (#1339), with one sentence for what was not used. Pure.
import type { EvidenceClaimKind, EvidenceFailure, EvidenceSourceReport } from '../../../services/semanticModelEvidence';
import type { RunContextReport } from '../../../services/semanticModelRuns';
import type { ContextReadCode } from '../../../services/semanticModelSuggestions';
import { formatDate } from '../../../ui/time';
import { n, plural } from './runReport';

export interface EvidenceNote {
  text: string;
  /** Something a person can put right; the others only explain. */
  warning: boolean;
}

/** Why the views of a connection were not read. `views`: "The views of Sales" or "The views of 2 databases of Sales". */
function viewsNotRead(code: string | null, views: string, connection: string, fileInstead: boolean): EvidenceNote {
  const warn = (text: string): EvidenceNote => ({ text, warning: true });
  switch (code) {
    case 'not_supported':
      return { text: `${connection} does not give the SQL of its views.${fileInstead ? '' : ' Add a SQL file to the context to use it here.'}`, warning: false };
    case 'permission_denied':
      return warn(`${views} were not read: the login may not see them. Ask for permission to read view definitions, then generate again.`);
    case 'no_warehouse':
      return warn(`${views} were not read: no warehouse was running. Start one that this connection may use, then generate again.`);
    case 'timeout':
      return warn(`${views} were not read: the data source did not answer in time. Generate again later.`);
    case 'connection_failed':
      return warn(`${views} were not read: the connection failed. Test the connection, then generate again.`);
    default:
      return warn(`${views} were not read: the data source refused the request. ${fileInstead ? 'Generate again later.' : 'Generate again, or add their SQL as a file.'}`);
  }
}

/** Why the query history of a connection was not read, or not all of it. */
function historyNotRead(code: string | null, connection: string, partly: boolean, fileInstead: boolean): EvidenceNote {
  const warn = (reason: string, next: string): EvidenceNote => ({ text: `The query history of ${connection} was ${partly ? 'read in part' : 'not read'}: ${reason}. ${next}`, warning: true });
  switch (code) {
    case 'not_supported':
      return { text: `Query history is not available for ${connection} yet.${fileInstead ? '' : ' Add SQL files your team uses to the context instead.'}`, warning: false };
    case 'settings_changed':
      return { text: `The query history of ${connection} was not used: it was switched off, or its settings changed, while it was read. Generate again to use it with the new settings.`, warning: false };
    case 'needs_permission':
    case 'permission_denied':
      return warn('the login may not see it', 'Open the connection to see what to ask your administrator for, then generate again.');
    case 'no_warehouse':
      return warn('no warehouse was running', 'Start one that this connection may use, then generate again.');
    case 'timeout':
      return warn('the data source did not answer in time', 'Generate again later.');
    case 'connection_failed':
      return warn('the connection failed', 'Test the connection, then generate again.');
    default:
      return warn('the data source refused the request', fileInstead ? 'Generate again later.' : 'Generate again, or add SQL files your team uses.');
  }
}

/**
 * What was read of a query history: "Run by 37 people, from Sep 30, 2026 to Dec 29, 2026." Also when no
 * query was read: a later run reads only what is newer than the last one. Null for one that was not read.
 */
export function evidenceDetail(source: EvidenceSourceReport): string | null {
  if (!isHistory(source) || isNotRead(source)) return null;
  const { people, since, until } = source;
  const by = people ? `run by ${plural(people, 'person', 'people')}` : '';
  const when = since && until ? `from ${formatDate(since)} to ${formatDate(until)}` : '';
  const text = [by, when].filter(Boolean).join(', ');
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}.` : null;
}

const FAILURES: Record<EvidenceFailure, { one: string; many: string; next?: string }> = {
  no_known_table: { one: 'reads none of the tables of this run', many: 'read none of the tables of this run', next: 'To learn from such SQL, add its tables to the model.' },
  parse_failed: { one: 'is written in a way Knecta cannot read yet', many: 'are written in a way Knecta cannot read yet' },
  not_a_query: { one: 'is not a query', many: 'are not queries' },
  too_long: { one: 'is over 50,000 characters', many: 'are over 50,000 characters', next: 'Split long SQL into shorter queries to use it.' },
};

const isNotRead = (source: EvidenceSourceReport) => source.status === 'failed' || source.status === 'skipped';
const isFile = (source: EvidenceSourceReport) => source.sourceKind === 'sql_file';
const isHistory = (source: EvidenceSourceReport) => source.sourceKind === 'query_history';
const NOUNS = { sql_file: ['statement', 'statements'], view: ['view', 'views'], query_history: ['query', 'queries'] } as const;
const noun = (source: EvidenceSourceReport, count: number) => {
  const [one, many] = NOUNS[source.sourceKind];
  return plural(count, one, many);
};

/** "12 views", "9 of 12 views used", "Not read". */
export function evidenceCount(source: EvidenceSourceReport): string {
  if (isNotRead(source)) return 'Not read';
  if (source.read === 0) return `No ${NOUNS[source.sourceKind][1]}`;
  return source.parsed === source.read ? noun(source, source.read) : `${n(source.parsed)} of ${noun(source, source.read)} used`;
}

/** A SQL file that was read names tables of the connection whose views or query history were not (#1350). */
export const hasFileInstead = (source: EvidenceSourceReport, all: readonly EvidenceSourceReport[]): boolean =>
  source.sourceKey !== null && isNotRead(source) && all.some((s) => isFile(s) && s.parsed > 0 && s.sourceKeys?.includes(source.sourceKey!));

/** What was not used of one source, and why. `connection`: the name of the connection of views and query history. */
export function evidenceNotes(source: EvidenceSourceReport, connection: string, fileInstead = false): EvidenceNote[] {
  const notes: EvidenceNote[] = [];
  const notRead = isNotRead(source);
  if (isFile(source)) {
    if (notRead) notes.push({ text: 'The file was not read: Knecta cannot read SQL for the connections of this run. It is still used as context.', warning: false });
  } else if (isHistory(source)) {
    // The limit is said below
    if (notRead || (source.status === 'partial' && source.code !== null && source.code !== 'limit_reached')) notes.push(historyNotRead(source.code, connection, !notRead, fileInstead));
    if (source.leftOut > 0 || source.code === 'limit_reached') {
      const older = source.leftOut > 0 ? plural(source.leftOut, 'older query was', 'older queries were') : 'Older queries were';
      notes.push({ text: `${older} left out: a run reads only so many. An administrator can change the limit.`, warning: false });
    }
  } else {
    if (source.databasesFailed > 0 || (notRead && source.unreadable === 0)) {
      const some = !notRead && source.databasesFailed > 0;
      notes.push(viewsNotRead(source.code, `The views of ${some ? `${plural(source.databasesFailed, 'database', 'databases')} of ` : ''}${connection}`, connection, fileInstead));
    }
    if (source.unreadable > 0) {
      notes.push({ text: `The login may not see the SQL of ${plural(source.unreadable, 'view', 'views')} of ${connection}. Ask for permission to read view definitions, then generate again.`, warning: true });
    }
    if (source.leftOut > 0) {
      notes.push({ text: `${plural(source.leftOut, 'view was', 'views were')} left out: a run reads at most 2,000. Add the SQL of the important ones as a file.`, warning: true });
    }
  }
  if (fileInstead) notes.push({ text: 'Its SQL file was used instead.', warning: false });
  for (const key of Object.keys(FAILURES) as EvidenceFailure[]) {
    const count = source.failed[key] ?? 0;
    if (count === 0) continue;
    const { one, many, next } = FAILURES[key];
    notes.push({ text: `${noun(source, count)} ${count === 1 ? one : many}.${next ? ` ${next}` : ''}`, warning: false });
  }
  if (source.claimsLeftOut > 0) notes.push({ text: `${plural(source.claimsLeftOut, 'finding', 'findings')} that few queries share ${source.claimsLeftOut === 1 ? 'was' : 'were'} left out.`, warning: false });
  return notes;
}

/** The findings of a run by kind, in the order the report lists them. */
export const CLAIM_LABELS: [EvidenceClaimKind, string][] = [
  ['table_use', 'Tables in use'],
  ['join', 'Joins'],
  ['filter', 'Filters'],
  ['grouping', 'Groupings'],
  ['expression', 'Calculations'],
];

/** Why a file of the context was not read, after its name. */
const FILE_NOT_READ: Record<ContextReadCode, string> = {
  NO_TEXT: 'no text in the file. Add a version with selectable text to use it.',
  ENCRYPTED: 'protected with a password. Add a copy without protection to use it.',
  TOO_LARGE: 'larger than Knecta reads. Split it and add the part that matters.',
  TOO_MANY_PAGES: 'more pages than Knecta reads. Split it and add the part that matters.',
  READ_TOO_SLOW: 'reading it took too long. Split it, or add it as text.',
  READER_STOPPED: 'the reading stopped before it ended. Remove the file and add it again.',
  UNSUPPORTED_TYPE: 'not of a type Knecta reads. Add it as PDF or text.',
  NOT_TEXT: 'not text in UTF-8. Save it as UTF-8 text and add it again.',
};

/** What the calls of a step do, for "did not fit in the step that ...". */
const STEP_DOES: Record<string, string> = {
  describe_datasets: 'describes tables',
  prove_relationships: 'finds relationships',
  cross_source_relationships: 'finds relationships across connections',
  suggest_domains: 'suggests domains',
  check_metrics: 'proposes metrics',
  verify_and_save: 'reviews the model',
};

/** Why the other tables of the schemas could not be listed, after "because". */
const NOT_LISTED: Record<string, string> = {
  permission_denied: 'the login may not see them',
  discovery_failed: 'the data source did not answer as expected',
  no_warehouse: 'no warehouse was running',
  unity_catalog_required: 'they are not in Unity Catalog',
  timed_out: 'the data source did not answer in time',
};

const own = <T,>(table: Record<string, T>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

/** The rows about the context: what it held, and how the steps read it. */
export function contextRows({ mode, notes, files, sections }: RunContextReport): [string, string][] {
  return [
    ...(notes.parts > 0 ? ([['Your notes', 'read by every step']] as [string, string][]) : []),
    ...(files.total > 0 ? ([['Your files', files.read < files.total ? `${n(files.read)} of ${n(files.total)}` : n(files.total)]] as [string, string][]) : []),
    ...(mode === 'selected' && sections
      ? ([['Parts of your files', n(sections.total)], ['General parts', `${n(sections.general)}, read by every step`], ['Parts about tables', n(sections.targeted)]] as [string, string][])
      : []),
  ];
}

export const readingSentence = ({ mode }: RunContextReport): string =>
  mode === 'selected' ? 'The context is large, so each step read your notes, the general parts and the parts about its tables.' : 'Every step read all of the context.';

/** The files the report names by id. */
export const namedParts = ({ files, notInRun }: RunContextReport): string[] => [...files.notRead.map((f) => f.partId), ...notInRun.partIds];

/** What the run could not use of the context. `names`: the file names by part; a file that is gone has none. */
export function contextNotUsed({ files, steps, notInRun }: RunContextReport, names: ReadonlyMap<string, string>): EvidenceNote[] {
  const notes: EvidenceNote[] = files.notRead.map(({ partId, code }) => ({ text: `${names.get(partId) ?? 'A file'}: ${own(FILE_NOT_READ, code) ?? 'Knecta could not read it. Add it in another form to use it.'}`, warning: true }));
  const held = steps.filter((s) => s.heldBack > 0);
  for (const { step, heldBack } of held) {
    const does = own(STEP_DOES, step);
    notes.push({ text: `${plural(heldBack, 'part', 'parts')} of your files did not fit in ${does ? `the step that ${does}` : 'another step'}.`, warning: false });
  }
  if (held.length > 0) notes.push({ text: 'To use them, shorten the files, or ask an administrator for a model that reads more.', warning: false });
  if (notInRun.sections > 0) {
    const [only, ...others] = notInRun.partIds;
    const file = others.length === 0 && only ? names.get(only) : undefined;
    notes.push({ text: `${plural(notInRun.sections, 'part', 'parts')} of ${file ?? 'your files'} ${notInRun.sections === 1 ? 'is' : 'are'} about tables that are not in this run.`, warning: false });
  }
  if (notInRun.namesCode) {
    const because = own(NOT_LISTED, notInRun.namesCode);
    notes.push({ text: `Every step may have read parts about tables that are not in this run: Knecta could not list those tables${because ? `, because ${because}` : ''}.`, warning: false });
  }
  return notes;
}
