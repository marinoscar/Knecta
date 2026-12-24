/**
 * Which connection of the model each source of an imported document is
 * (#647). The API answers 422 `IMPORT_SOURCE_UNMAPPED` with the datasets it
 * could not place; the person says, per database or source key of the
 * document, which connection it is, and that goes back as `sourceMap`. Pure.
 */
import { load } from 'js-yaml';
import { ApiError } from '../../../services/api';
import type { ImportResult, InterchangeFormat, SourceCheck } from '../../../services/semanticModelInterchange';
import type { SemanticModelSource } from '../../../types';
import { keyLabel, sourceLabel } from '../modelSources';
import { findDataset, knectaValue } from '../review/datasetDocument';
import { sourceNames } from '../sourceNames';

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

function parse(text: string, format: InterchangeFormat): unknown {
  try {
    return format === 'json' ? JSON.parse(text) : load(text);
  } catch {
    return null;
  }
}

/** The sources to ask about, from the error of a dry run; null for any other error. */
export function unmappedSources(err: unknown, text: string, format: InterchangeFormat): UnmappedSources | null {
  if (!(err instanceof ApiError) || err.code !== 'IMPORT_SOURCE_UNMAPPED') return null;
  const unmapped = (err.details as { unmapped?: { dataset: string; source: string }[] } | undefined)?.unmapped ?? [];
  const document = parse(text, format);
  const sources = new Map<string, DocumentSource>();
  const nameless: string[] = [];
  for (const { dataset, source } of unmapped) {
    const stated = knectaValue(findDataset(document, dataset), 'source_key');
    const names = sourceNames(source);
    const name = typeof stated === 'string' && stated.trim() ? stated.trim() : names?.length === 3 ? names[0] : null;
    if (!name) nameless.push(dataset);
    else {
      const id = name.toLowerCase();
      const own = sources.get(id) ?? { name, datasets: [] };
      own.datasets.push(dataset);
      sources.set(id, own);
    }
  }
  return { sources: [...sources.values()], nameless };
}

/** What was asked before stays, so that an answer can be changed. */
export function mergeSources(before: UnmappedSources | null, next: UnmappedSources): UnmappedSources {
  const asked = new Set(next.sources.map((s) => s.name.toLowerCase()));
  return { sources: [...(before?.sources ?? []).filter((s) => !asked.has(s.name.toLowerCase())), ...next.sources], nameless: next.nameless };
}

/** Datasets per connection of the model, in the order of its sources. */
export function datasetsPerSource(mapping: NonNullable<ImportResult['sourceMapping']>, sources: readonly SemanticModelSource[]): { key: string; label: string; count: number }[] {
  return sources
    .map((s) => ({ key: s.key, label: sourceLabel(s, sources), count: mapping.filter((m) => m.sourceKey === s.key).length }))
    .filter((s) => s.count > 0);
}

const UNCHECKED: Record<SourceCheck['unchecked'][number]['reason'], string> = {
  unparsed_source: 'the source does not name a table',
  source_unknown: 'the document does not say which connection it is on',
  listing_failed: 'the tables of the schema could not be listed',
  limit: 'too many schemas to look up',
};

const MAX_NAMES = 10;
const named = (datasets: string[]) => (datasets.length <= MAX_NAMES ? datasets.join(', ') : `${datasets.slice(0, MAX_NAMES).join(', ')} and ${(datasets.length - MAX_NAMES).toLocaleString('en-US')} more`);

/** Per connection, which datasets were not found and which could not be looked up, and why. */
export function sourceCheckLines(check: SourceCheck, mapping: ImportResult['sourceMapping'], sources: readonly SemanticModelSource[]): { key: string; label: string; notes: string[] }[] {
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
