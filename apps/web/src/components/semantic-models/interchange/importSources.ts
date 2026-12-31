/**
 * Which connection of the model each source of an imported document is
 * (#647). The check lists the datasets it could not place (OSL.14); the person
 * says, per database of the document, which connection it is, and that goes
 * back as `sourceMap`. And what a check says per connection. Pure.
 */
import { load } from 'js-yaml';
import type { SourceMapping, InterchangeFormat, SourceCheck } from '../../../services/semanticModelInterchange';
import type { SemanticModelSource } from '../../../types';
import { keyLabel, sourceLabel } from '../modelSources';

/** One source of the document, and its datasets that could not be placed. */
export interface DocumentSource {
  /** What `sourceMap` names it by: the source key the dataset states, else its database. */
  name: string;
  datasets: string[];
}

export interface UnmappedSources {
  sources: DocumentSource[];
  /** Datasets that state neither a source key nor a database: only the document can say where they are. */
  nameless: string[];
}

export function parseDocument(text: string, format: InterchangeFormat): unknown {
  try {
    return format === 'json' ? JSON.parse(text) : load(text);
  } catch {
    return null;
  }
}

/** Datasets per connection of the model, in the order of its sources. */
export function datasetsPerSource(mapping: SourceMapping, sources: readonly SemanticModelSource[], label = sourceLabel): { key: string; label: string; count: number }[] {
  return sources
    .map((s) => ({ key: s.key, label: label(s, sources), count: mapping.filter((m) => m.sourceKey === s.key).length }))
    .filter((s) => s.count > 0);
}

const UNCHECKED: Record<SourceCheck['unchecked'][number]['reason'], string> = {
  unparsed_source: 'the source does not name a table',
  source_unknown: 'the document does not say which connection it is on',
  listing_failed: 'the tables of the schema could not be listed',
  limit: 'too many schemas to look up',
  query_not_read: 'the query could not be read',
  connection_access_required: 'you have no access to its connection',
};

const MAX_NAMES = 10;
const named = (datasets: string[]) => (datasets.length <= MAX_NAMES ? datasets.join(', ') : `${datasets.slice(0, MAX_NAMES).join(', ')} and ${(datasets.length - MAX_NAMES).toLocaleString('en-US')} more`);

/** Per connection, which datasets were not found and which could not be looked up, and why. */
export function sourceCheckLines(check: SourceCheck, mapping: SourceMapping | undefined, sources: readonly SemanticModelSource[]): { key: string; label: string; notes: string[] }[] {
  const keyOf = new Map((mapping ?? []).map((m) => [m.dataset, m.sourceKey]));
  const groups = new Map<string, Map<string, string[]>>();
  const add = (dataset: string, note: string, unknown = false) => {
    const key = unknown ? '' : (keyOf.get(dataset) ?? '');
    const notes = groups.get(key) ?? new Map<string, string[]>();
    notes.set(note, [...(notes.get(note) ?? []), dataset]);
    groups.set(key, notes);
  };
  for (const m of check.missing) add(m.dataset, 'Not found');
  for (const u of check.unchecked) add(u.dataset, `Not looked up, ${UNCHECKED[u.reason] ?? u.reason}`, u.reason === 'source_unknown');
  return [...groups].map(([key, notes]) => ({
    key,
    label: key ? keyLabel(key, sources) : 'Connection not known',
    notes: [...notes].map(([note, datasets]) => `${note}: ${named(datasets)}`),
  }));
}
