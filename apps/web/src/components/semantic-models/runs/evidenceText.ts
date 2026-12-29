// Every word of the run report about views, SQL files (#1347) and query history (#1349): what was read of each, and one
// sentence with a next action for what was not. Pure.
import type { EvidenceClaimKind, EvidenceFailure, EvidenceSourceReport } from '../../../services/semanticModelEvidence';
import { formatDate } from '../../../ui/time';
import { n, plural } from './runReport';

export interface EvidenceNote {
  text: string;
  /** Something a person can put right; the others only explain. */
  warning: boolean;
}

/** Why the views of a connection were not read. `views`: "The views of Sales" or "The views of 2 databases of Sales". */
function viewsNotRead(code: string | null, views: string, connection: string): EvidenceNote {
  const warn = (text: string): EvidenceNote => ({ text, warning: true });
  switch (code) {
    case 'not_supported':
      return { text: `${connection} does not give the SQL of its views. Add a SQL file to the context to use it here.`, warning: false };
    case 'permission_denied':
      return warn(`${views} were not read: the login may not see them. Ask for permission to read view definitions, then generate again.`);
    case 'no_warehouse':
      return warn(`${views} were not read: no warehouse was running. Start one that this connection may use, then generate again.`);
    case 'timeout':
      return warn(`${views} were not read: the data source did not answer in time. Generate again later.`);
    case 'connection_failed':
      return warn(`${views} were not read: the connection failed. Test the connection, then generate again.`);
    default:
      return warn(`${views} were not read: the data source refused the request. Generate again, or add their SQL as a file.`);
  }
}

/** Why the query history of a connection was not read, or not all of it. */
function historyNotRead(code: string | null, connection: string, partly: boolean): EvidenceNote {
  const warn = (reason: string, next: string): EvidenceNote => ({ text: `The query history of ${connection} was ${partly ? 'read in part' : 'not read'}: ${reason}. ${next}`, warning: true });
  switch (code) {
    case 'not_supported':
      return { text: `Query history is not available for ${connection} yet. Add SQL files your team uses to the context instead.`, warning: false };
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
      return warn('the data source refused the request', 'Generate again, or add SQL files your team uses.');
  }
}

/** "Run by 37 people, from Sep 30, 2026 to Dec 29, 2026." */
function historyPeriod({ people, since, until }: EvidenceSourceReport): string | null {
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

const isFile = (source: EvidenceSourceReport) => source.sourceKind === 'sql_file';
const isHistory = (source: EvidenceSourceReport) => source.sourceKind === 'query_history';
const NOUNS = { sql_file: ['statement', 'statements'], view: ['view', 'views'], query_history: ['query', 'queries'] } as const;
const noun = (source: EvidenceSourceReport, count: number) => {
  const [one, many] = NOUNS[source.sourceKind];
  return plural(count, one, many);
};

/** "12 views", "9 of 12 views used", "Not read". */
export function evidenceCount(source: EvidenceSourceReport): string {
  if (source.status === 'failed' || source.status === 'skipped') return 'Not read';
  if (source.read === 0) return `No ${NOUNS[source.sourceKind][1]}`;
  return source.parsed === source.read ? noun(source, source.read) : `${n(source.parsed)} of ${noun(source, source.read)} used`;
}

/** What a person should know about one source. `connection`: the name of the connection of views and query history. */
export function evidenceNotes(source: EvidenceSourceReport, connection: string): EvidenceNote[] {
  const notes: EvidenceNote[] = [];
  const notRead = source.status === 'failed' || source.status === 'skipped';
  if (isFile(source)) {
    if (notRead) notes.push({ text: 'The file was not read: Knecta cannot read SQL for the connections of this run. The AI model still reads it as context.', warning: false });
  } else if (isHistory(source)) {
    // Also when nothing was read: a later run reads only what is newer than the last one
    const period = notRead ? null : historyPeriod(source);
    if (period) notes.push({ text: period, warning: false });
    // The limit is said below
    if (notRead || (source.status === 'partial' && source.code !== null && source.code !== 'limit_reached')) notes.push(historyNotRead(source.code, connection, !notRead));
    if (source.leftOut > 0 || source.code === 'limit_reached') {
      const older = source.leftOut > 0 ? plural(source.leftOut, 'older query was', 'older queries were') : 'Older queries were';
      notes.push({ text: `${older} left out: a run reads only so many. An administrator can change the limit.`, warning: false });
    }
  } else {
    if (source.databasesFailed > 0 || (notRead && source.unreadable === 0)) {
      const some = !notRead && source.databasesFailed > 0;
      notes.push(viewsNotRead(source.code, `The views of ${some ? `${plural(source.databasesFailed, 'database', 'databases')} of ` : ''}${connection}`, connection));
    }
    if (source.unreadable > 0) {
      notes.push({ text: `The login may not see the SQL of ${plural(source.unreadable, 'view', 'views')} of ${connection}. Ask for permission to read view definitions, then generate again.`, warning: true });
    }
    if (source.leftOut > 0) {
      notes.push({ text: `${plural(source.leftOut, 'view was', 'views were')} left out: a run reads at most 2,000. Add the SQL of the important ones as a file.`, warning: true });
    }
  }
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
