/**
 * Retrieval recall (DA2.6): the share of the tables a question's reference SQL
 * reads that the agent's grounding put in front of the LLM.
 *
 * Tables are compared by their last name component, lower-cased
 * (`knecta_bench.orders` and `orders` are the same table), which is enough for
 * a fixture whose dataset names equal their table names.
 */
import { TimedEvent } from './types';

const IDENT = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)';
const TABLE_REF = new RegExp(`\\b(?:from|join)\\s+(${IDENT}(?:\\s*\\.\\s*${IDENT}){0,2})`, 'gi');
/** Constructs where FROM does not introduce a table. */
const NON_TABLE_FROM = /\b(?:extract|substring|trim|overlay|position)\s*\([^()]*\)|\bdistinct\s+from\b/gi;
const CTE_NAME = new RegExp(`(?:\\bwith(?:\\s+recursive)?|,)\\s*(${IDENT})\\s+as\\s*\\(`, 'gi');

function unquote(part: string): string {
  return part.trim().replace(/^["`[]|["`\]]$/g, '');
}

/** Last component of a (possibly qualified) table name, lower-cased. */
export function tableKey(name: string): string {
  const parts = name.split('.').map(unquote).filter(Boolean);
  return (parts[parts.length - 1] ?? '').toLowerCase();
}

/**
 * Tables read by a SQL statement (FROM and JOIN targets, CTE names removed),
 * as table keys, sorted and de-duplicated.
 */
export function extractReferenceTables(sql: string | null | undefined): string[] {
  if (!sql) return [];
  sql = sql.replace(NON_TABLE_FROM, ' ');
  const ctes = new Set<string>();
  for (const m of sql.matchAll(CTE_NAME)) ctes.add(tableKey(m[1]));
  const tables = new Set<string>();
  for (const m of sql.matchAll(TABLE_REF)) {
    const key = tableKey(m[1]);
    if (key && !ctes.has(key)) tables.add(key);
  }
  return [...tables].sort();
}

/**
 * Tables the grounding step retrieved, from the `discovery_complete` event:
 * the context pack's datasets (`packDatasets`, with their source table) when
 * present, otherwise the older `matchedDatasets` names.
 */
export function retrievedTablesFromEvents(events: TimedEvent[]): string[] {
  const keys = new Set<string>();
  for (const { event } of events) {
    if (event.type !== 'discovery_complete') continue;
    if (Array.isArray(event.packDatasets)) {
      for (const d of event.packDatasets) {
        if (typeof d?.source === 'string' && d.source) keys.add(tableKey(d.source));
        if (typeof d?.name === 'string' && d.name) keys.add(tableKey(d.name));
      }
    } else if (Array.isArray(event.matchedDatasets)) {
      for (const d of event.matchedDatasets) {
        if (typeof d?.name === 'string' && d.name) keys.add(tableKey(d.name));
      }
    }
  }
  return [...keys].sort();
}

/** Share of reference tables present in the retrieved set; null without reference tables. */
export function retrievalRecall(referenceTables: string[], retrievedTables: string[]): number | null {
  if (referenceTables.length === 0) return null;
  const retrieved = new Set(retrievedTables.map(tableKey));
  const hits = referenceTables.filter((t) => retrieved.has(tableKey(t))).length;
  return hits / referenceTables.length;
}
