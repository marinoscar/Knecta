// Every word of the run report about views and SQL files (#1347): what was read of each, and one
// sentence with a next action for what was not. Pure.
import type { EvidenceClaimKind, EvidenceFailure, EvidenceSourceReport } from '../../../services/semanticModelEvidence';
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
      return warn(`${views} were not read: the data source refused the request. Generate again, or add their SQL as a file.`);
  }
}

const FAILURES: Record<EvidenceFailure, { one: string; many: string; next?: string }> = {
  no_known_table: { one: 'reads none of the tables of this run', many: 'read none of the tables of this run', next: 'To learn from such SQL, add its tables to the model.' },
  parse_failed: { one: 'is written in a way Knecta cannot read yet', many: 'are written in a way Knecta cannot read yet' },
  not_a_query: { one: 'is not a query', many: 'are not queries' },
  too_long: { one: 'is over 50,000 characters', many: 'are over 50,000 characters', next: 'Split long SQL into shorter queries to use it.' },
};

const isFile = (source: EvidenceSourceReport) => source.sourceKind === 'sql_file';
const noun = (source: EvidenceSourceReport, count: number) => (isFile(source) ? plural(count, 'statement', 'statements') : plural(count, 'view', 'views'));

/** "12 views", "9 of 12 views used", "Not read". */
export function evidenceCount(source: EvidenceSourceReport): string {
  if (source.status === 'failed' || source.status === 'skipped') return 'Not read';
  if (source.read === 0) return isFile(source) ? 'No statements' : 'No views';
  return source.parsed === source.read ? noun(source, source.read) : `${n(source.parsed)} of ${noun(source, source.read)} used`;
}

/** A SQL file that was read names tables of the connection whose views were not (#1350). */
export const hasFileInstead = (source: EvidenceSourceReport, all: readonly EvidenceSourceReport[]): boolean =>
  source.sourceKey !== null && (source.status === 'failed' || source.status === 'skipped') && all.some((s) => isFile(s) && s.parsed > 0 && s.sourceKeys?.includes(source.sourceKey!));

/** What a person should know about one source. `connection`: the name of the connection of views. */
export function evidenceNotes(source: EvidenceSourceReport, connection: string, fileInstead = false): EvidenceNote[] {
  const notes: EvidenceNote[] = [];
  const notRead = source.status === 'failed' || source.status === 'skipped';
  if (isFile(source)) {
    if (notRead) notes.push({ text: 'The file was not read: Knecta cannot read SQL for the connections of this run. The AI model still reads it as context.', warning: false });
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
