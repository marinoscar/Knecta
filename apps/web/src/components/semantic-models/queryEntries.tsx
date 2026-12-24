/**
 * A query dataset as the screens that read one name it (#673).
 *
 * A dataset whose source is a query has no table. The API then says so in two
 * ways: an entry of the schema drift or of a failed list carries
 * `sourceKind: "query"` with its `dataset`, and a run names it
 * `(query).<dataset>` wherever it names a table (progress, the plan, the run
 * report). No screen shows that run name: it shows the dataset's name with
 * the "Query" chip.
 */
import { Box } from '@mui/material';
import { QueryChip } from './authoring/dataset/query/QueryParts';

/** The schema part of the name a run gives a query dataset. No catalog has it. */
export const QUERY_SCHEMA = '(query)';
const QUERY_PREFIX = `${QUERY_SCHEMA}.`;

/** What the API says of an entry that can come from a query dataset. */
export interface QueryNamed {
  table: string;
  sourceKind?: 'query';
  dataset?: string;
}

/** The dataset of a run name `(query).<dataset>`; null for the name of a table. */
export function queryDatasetOfName(name: string): string | null {
  return name.startsWith(QUERY_PREFIX) && name.length > QUERY_PREFIX.length ? name.slice(QUERY_PREFIX.length) : null;
}

/** The query dataset an entry is about; null for an entry of a table. */
export function queryDatasetOf(entry: QueryNamed): string | null {
  if (entry.sourceKind === 'query') return entry.dataset || queryDatasetOfName(entry.table) || null;
  return queryDatasetOfName(entry.table);
}

/** The name to show for a table or a query dataset of a run: never the `(query).` prefix. */
export const runTableName = (name: string): string => queryDatasetOfName(name) ?? name;

type Named = string | QueryNamed;
const isQueryNamed = (e: Named): boolean => (typeof e === 'string' ? queryDatasetOfName(e) : queryDatasetOf(e)) !== null;
const counted = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** "2 tables", "1 dataset from a query" or "2 tables and 1 dataset from a query": what a run could not generate. */
export function failedCountWords(entries: readonly Named[]): string {
  const queries = entries.filter(isQueryNamed).length;
  const tables = entries.length - queries;
  return [tables > 0 || queries === 0 ? counted(tables, 'table', 'tables') : null, queries > 0 ? counted(queries, 'dataset from a query', 'datasets from a query') : null]
    .filter(Boolean)
    .join(' and ');
}

/** What a list of failures holds, for a button or a heading: "tables", "queries" or "tables and queries". */
export function failedNoun(entries: readonly Named[]): string {
  const queries = entries.filter(isQueryNamed).length;
  return queries === 0 ? 'tables' : queries === entries.length ? 'queries' : 'tables and queries';
}

/** The same in a sentence, where no chip can stand: "order_names (a query)". */
export function runTableWords(name: string): string {
  const dataset = queryDatasetOfName(name);
  return dataset === null ? name : `${dataset} (a query)`;
}

const MONO = { fontFamily: 'monospace', overflowWrap: 'anywhere' } as const;

/** The name of a table, or of a query dataset with its chip, in a list or a title. */
export function RunTableName({ name }: { name: string }) {
  const dataset = queryDatasetOfName(name);
  if (dataset === null) {
    return (
      <Box component="span" sx={MONO}>
        {name}
      </Box>
    );
  }
  return (
    <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, rowGap: 0.25, minWidth: 0, verticalAlign: 'middle' }}>
      <Box component="span" sx={MONO}>
        {dataset}
      </Box>
      <QueryChip />
    </Box>
  );
}

/** The same for an entry that says its kind (`sourceKind`, `dataset`). */
export function EntryName({ entry }: { entry: QueryNamed }) {
  const dataset = queryDatasetOf(entry);
  return <RunTableName name={dataset === null ? entry.table : `${QUERY_PREFIX}${dataset}`} />;
}
