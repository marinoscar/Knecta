/** How the selection came together (#1343): one chip per whole schema, per search and for the documents, and one for the tables picked by themselves. */
import { schemaLabel } from '../../../services/catalog';
import type { SelectedTable } from './useTableSelection';

const PICKED = 'picked';

/** Case makes no other search. */
export function wayKey({ via, q = '', connectionId, database, schema }: SelectedTable): string {
  if (via === 'schema') return JSON.stringify([via, connectionId, database, schema]);
  if (via === 'search') return JSON.stringify([via, q.toLowerCase()]);
  return via ?? PICKED;
}

export interface SelectionWay {
  key: string;
  label: string;
  count: number;
}

const n = (v: number) => v.toLocaleString('en-US');

function nameOfWay(t: SelectedTable, count: number): string {
  if (t.via === 'schema') return `Whole schema ${t.database}.${schemaLabel(t.schema)} · ${n(count)}`;
  if (t.via === 'search') return `Search "${t.q ?? ''}" · ${n(count)}`;
  if (t.via === 'documents') return `In your documents · ${n(count)}`;
  return `${n(count)} picked one by one`;
}

/** The ways of a selection in the order they were used, the tables picked by themselves last. */
export function selectionWays(tables: Iterable<SelectedTable>, nameOf: (connectionId: string) => string): SelectionWay[] {
  const ways = new Map<string, { first: SelectedTable; count: number }>();
  for (const t of tables) {
    const key = wayKey(t);
    const way = ways.get(key);
    if (way) way.count += 1;
    else ways.set(key, { first: t, count: 1 });
  }
  // The same schema name in two connections
  const places = new Map<string, number>();
  const placeOf = (t: SelectedTable) => JSON.stringify([t.database, t.schema]);
  for (const { first } of ways.values()) if (first.via === 'schema') places.set(placeOf(first), (places.get(placeOf(first)) ?? 0) + 1);
  const listed = [...ways].map(([key, { first, count }]) => {
    const label = nameOfWay(first, count);
    return { key, count, label: first.via === 'schema' && (places.get(placeOf(first)) ?? 0) > 1 ? `${nameOf(first.connectionId)}: ${label}` : label };
  });
  return [...listed.filter((w) => w.key !== PICKED), ...listed.filter((w) => w.key === PICKED)];
}
