/** The tables of the model as "Choose a table" lists them (OSL.2): where each lives, what was suggested and what a search finds. */
import type { MappingSuggestion, MatchStrength } from '../../../services/connectData';
import type { OntologyDataLink } from '../../../types';

export type LinkedTable = OntologyDataLink['tables'][number];

/** More than one only when the model reads two or more connections. */
export interface SourceName {
  key: string;
  label: string;
}

/**
 * What each connection of the model is called. Two sources of one name are told
 * apart by their database. Empty when the model is hidden.
 */
export function sourceNames(link: Pick<OntologyDataLink, 'semanticModel' | 'sources'>): SourceName[] {
  if (link.semanticModel?.hidden) return [];
  const named = link.sources.map((s) => ({ ...s, name: s.connectionName ?? s.databaseName ?? s.key }));
  return named.map((s) => ({
    key: s.key,
    label: named.some((o) => o.key !== s.key && o.name === s.name) ? `${s.name} · ${s.databaseName ?? s.key}` : s.name,
  }));
}

/** The connection a table is in; null when it cannot be told. */
export function connectionOf(table: LinkedTable | undefined, sources: SourceName[]): string | null {
  if (!table) return null;
  if (table.sourceKey === null) return sources.length === 1 ? sources[0].label : null;
  return sources.find((s) => s.key === table.sourceKey)?.label ?? null;
}

export interface SuggestedTable {
  table: LinkedTable;
  strength: MatchStrength;
  reasons: string[];
  /** Of the best suggestion only: whether each attribute has a field. */
  attributes: Array<{ field: string | null }>;
}

/** The suggested tables that can be chosen, the best first. One the graph does not have, or that matches nothing, is left out. */
export function suggestedTables(item: MappingSuggestion | undefined, tables: LinkedTable[]): SuggestedTable[] {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const all = [
    ...(item?.suggestion ? [{ ...item.suggestion, attributes: item.suggestion.attributes }] : []),
    ...(item?.alternatives ?? []).map((a) => ({ ...a, attributes: [] })),
  ];
  const seen = new Set<string>();
  return all.flatMap((s) => {
    const table = byName.get(s.dataset);
    if (!table || s.strength === 'none' || seen.has(s.dataset)) return [];
    seen.add(s.dataset);
    return [{ table, strength: s.strength, reasons: s.reasons, attributes: s.attributes }];
  });
}

/**
 * Whether a search finds a table: by its name, or by the name of a field that
 * is loaded already (`field` is then the one that was found). `q` is lower case.
 */
export function foundBy(name: string, fields: string[] | undefined, q: string): { field: string | null } | null {
  if (!q || name.toLowerCase().includes(q)) return { field: null };
  const field = fields?.find((f) => f.toLowerCase().includes(q));
  return field === undefined ? null : { field };
}

export interface TableGroup {
  key: string;
  /** Null: no title, the model reads one connection. */
  title: string | null;
  tables: LinkedTable[];
}

/** By connection, in the order of the model. One group without a title for one connection, "Tables" for a hidden model. */
export function groupTables(tables: LinkedTable[], sources: SourceName[], hidden: boolean): TableGroup[] {
  if (hidden || sources.length < 2) return [{ key: 'all', title: hidden ? 'Tables' : null, tables }];
  const known = new Set(sources.map((s) => s.key));
  return [
    ...sources.map((s) => ({ key: s.key, title: s.label, tables: tables.filter((t) => t.sourceKey === s.key) })),
    { key: '', title: 'Other tables', tables: tables.filter((t) => t.sourceKey === null || !known.has(t.sourceKey)) },
  ].filter((g) => g.tables.length > 0);
}
