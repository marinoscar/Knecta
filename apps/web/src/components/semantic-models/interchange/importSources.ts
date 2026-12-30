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

export function parseDocument(text: string, format: InterchangeFormat): unknown {
  try {
    return format === 'json' ? JSON.parse(text) : load(text);
  } catch {
    return null;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A dataset of the document: under `semantic_model[0]` in 0.1.1, at the root in 0.3 (#768). */
function documentDataset(document: unknown, name: string): Obj | null {
  if (!isObj(document) || document.semantic_model !== undefined) return findDataset(document, name);
  const datasets = Array.isArray(document.datasets) ? document.datasets : [];
  return datasets.filter(isObj).find((d) => d.name === name) ?? null;
}

/** The source key a dataset states: Knecta's 0.1.1 extension, or its 0.3 one, whose data is an object. */
function statedKey(dataset: Obj | null): string | null {
  const entries = Array.isArray(dataset?.nonportable_extensions) ? dataset.nonportable_extensions.filter(isObj) : [];
  const knecta = entries.find((e) => typeof e.vendor_name === 'string' && e.vendor_name.toUpperCase() === 'KNECTA');
  const key = isObj(knecta?.data) ? knecta.data.source_key : knectaValue(dataset, 'source_key');
  return typeof key === 'string' && key.trim() ? key.trim() : null;
}

/** The database a dataset's source names: the first of three names, as text or as a 0.3 `identifier`. */
function statedDatabase(dataset: Obj | null, source: string): string | null {
  const own = dataset?.source;
  const names = isObj(own) && Array.isArray(own.identifier) ? own.identifier : sourceNames(source);
  return names?.length === 3 && typeof names[0] === 'string' && names[0].trim() ? names[0].trim() : null;
}

/** The sources to ask about, from the error of a dry run; null for any other error. */
export function unmappedSources(err: unknown, text: string, format: InterchangeFormat): UnmappedSources | null {
  if (!(err instanceof ApiError) || err.code !== 'IMPORT_SOURCE_UNMAPPED') return null;
  const unmapped = (err.details as { unmapped?: { dataset: string; source: string }[] } | undefined)?.unmapped ?? [];
  const document = parseDocument(text, format);
  const sources = new Map<string, DocumentSource>();
  const nameless: string[] = [];
  for (const { dataset, source } of unmapped) {
    const own = documentDataset(document, dataset);
    const name = statedKey(own) ?? statedDatabase(own, source);
    if (!name) nameless.push(dataset);
    else {
      const id = name.toLowerCase();
      const asked = sources.get(id) ?? { name, datasets: [] };
      asked.datasets.push(dataset);
      sources.set(id, asked);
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
export function datasetsPerSource(mapping: NonNullable<ImportResult['sourceMapping']>, sources: readonly SemanticModelSource[], label = sourceLabel): { key: string; label: string; count: number }[] {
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
