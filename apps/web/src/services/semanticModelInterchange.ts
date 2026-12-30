/**
 * SMQ.15 (#323): a semantic model as an Ossie document. Import with a dry
 * run, validate on demand (Ossie schema and Knecta's checks), and export as
 * YAML or JSON in the stored 0.1.1 shape or the Ossie 0.3 development shape.
 * Import and validate read both versions (#768); the model is stored as 0.1.1.
 *
 * Applying an import sends `If-Match` with the model version the page loaded;
 * the API answers 409 `MODEL_VERSION_STALE` when it is no longer current.
 */
import { api } from './api';
import { readBody } from './http';
import type { SemanticModelSource } from '../types';
import type { ElementKind } from './semanticModelElements';

export type InterchangeFormat = 'yaml' | 'json';
export type ImportMode = 'replace' | 'merge';
/** `0.1.1` is the stored shape; `0.3` is Ossie 0.3.0.dev0, a development version. */
export type ExportSpec = '0.1.1' | '0.3';

/** One located problem. Messages name elements and keys, never document text. */
export interface LocatedProblem {
  source: 'ossie' | 'knecta' | 'parse';
  severity: 'error' | 'warning';
  /** JSON Pointer (RFC 6901) into the document; '' for the root or when unknown. */
  pointer: string;
  message: string;
  code?: string;
  /** The dataset, field, relationship or metric the pointer falls in. */
  element?: { kind: ElementKind; key: string } | null;
  /** Merge only: the pointer is into the imported document or the merged result. */
  document?: 'imported' | 'result';
  /** 1-based, for a parse error of the text. */
  line?: number;
  column?: number;
}

export interface KindDiff {
  added: string[];
  changed: string[];
  removed: string[];
}

export interface DiffCounts {
  added: number;
  changed: number;
  removed: number;
}

export const ELEMENT_KINDS: ElementKind[] = ['dataset', 'field', 'relationship', 'metric'];

/** Whether every dataset `source` names a table or view on the model's connection. */
export interface SourceCheck {
  /** `checked`: every source was looked up; `inconclusive`: some could not be; `skipped`: no lookup ran. */
  status: 'checked' | 'inconclusive' | 'skipped';
  checked: number;
  missing: { dataset: string; source: string; pointer: string }[];
  unchecked: { dataset: string; source: string; pointer: string; reason: 'unparsed_source' | 'source_unknown' | 'listing_failed' | 'limit' | 'query_not_read' | 'connection_access_required' }[];
  reason?: 'discovery_unavailable' | 'no_datasets';
}

/** #768: something a 0.3 document says that the stored 0.1.1 shape cannot hold. Names and codes only. */
export interface LossyMapping {
  /** JSON Pointer into the imported 0.3 document. */
  pointer: string;
  code: string;
  element: { kind: ElementKind; key: string } | null;
  detail?: string;
}

/** Whether a version is the 0.3 development line. */
export function isOssie03(specVersion: string | null | undefined): boolean {
  return !!specVersion && /^0\.3(\.|$)/.test(specVersion);
}

export interface ImportBody {
  document: string | Record<string, unknown>;
  format?: InterchangeFormat;
  mode: ImportMode;
  dryRun?: boolean;
  /** The name of the chosen file, for the history of the model; at most 200 characters. */
  fileName?: string;
  /** #647: a database or source key of the document to a source key of the model. */
  sourceMap?: Record<string, string>;
}

/** OSL.9 (#1512): the most concepts an impact lists. */
export const MAX_IMPACT_CONCEPTS = 200;

/** A concept of an ontology that loses its data by an import. */
export interface ImpactConcept {
  ontologyId: string;
  ontologyName: string;
  name: string;
  displayName: string;
  reason: 'table_removed' | 'table_renamed' | 'field_removed' | 'field_renamed';
  table: string;
  /** Of a rename, which only a workbook knows: the new name of the table or field. */
  renamedTo?: string;
}

/** What an import takes from the ontologies of the model; of those the person cannot see, numbers only. */
export interface ImportImpact {
  concepts: ImpactConcept[];
  verifiedQueries: number;
  ontologiesToRebuild: { id: string; name: string }[];
  hidden: { concepts: number; verifiedQueries: number; ontologies: number };
}

export interface ImportResult {
  dryRun: boolean;
  mode: ImportMode;
  valid: boolean;
  problems: LocatedProblem[];
  warnings: LocatedProblem[];
  fixedIssues: string[];
  diff: Record<ElementKind, KindDiff> | null;
  counts: (Record<ElementKind, DiffCounts> & { total: DiffCounts }) | null;
  modelChanged: boolean;
  documentChanged: boolean;
  sources: SourceCheck;
  /** Dry run: the source of the model each dataset goes to. */
  sourceMapping?: { dataset: string; sourceKey: string }[];
  /** The version of the imported document: `0.1.1` or `0.3.0.dev0`. */
  specVersion: string;
  /** What a 0.3 document says that is left out; empty for 0.1.1. */
  lossy?: LossyMapping[];
  impact: ImportImpact;
  modelVersion: number;
  elements?: { created: number; removed: number; renamed: number; reinstated: number; reset: number };
}

/** Where a source of the document is; `database` null: the databases the document names. */
export interface NewModelSourceTarget {
  connectionId: string;
  database: string | null;
}

/** #958: a new model from a document. */
export interface NewModelImportBody {
  name: string;
  document: string | Record<string, unknown>;
  format?: InterchangeFormat;
  dryRun?: boolean;
  /** The name of the chosen file, for the history of the model; at most 200 characters. */
  fileName?: string;
  /** By database or source key of the document. */
  sourceMap?: Record<string, NewModelSourceTarget>;
  /** For datasets that name neither. */
  defaultSource?: NewModelSourceTarget;
}

export interface NewModelImportResult {
  dryRun: boolean;
  valid: boolean;
  /** Pointers go into the document as it was given. */
  problems: LocatedProblem[];
  warnings: LocatedProblem[];
  fixedIssues: string[];
  /** Null when the document is not valid. */
  counts: Record<ElementKind, number> | null;
  sources: SourceCheck;
  modelSources: SemanticModelSource[];
  sourceMapping: { dataset: string; sourceKey: string }[];
  /** Databases of the document that the chosen ones replace. */
  databasesChanged: { from: string; to: string; datasets: number }[];
  specVersion: string;
  lossy?: LossyMapping[];
  suggestedName: string | null;
  /** Null on a dry run. */
  semanticModel: { id: string; name: string; modelVersion: number } | null;
}

export interface ValidateResult {
  /** True when the stored model was checked and its Ossie columns updated. */
  stored: boolean;
  modelVersion: number;
  validatedAt: string;
  ossie: { specVersion: string; valid: boolean; problems: LocatedProblem[]; truncated: boolean };
  /** What an import of this 0.3 text would leave out; empty for 0.1.1. */
  lossy?: LossyMapping[];
  knecta: {
    valid: boolean;
    problems: LocatedProblem[];
    warnings: LocatedProblem[];
    fixedIssues: string[];
    sources: SourceCheck;
  };
}

export interface ExportedModelFile {
  text: string;
  fileName: string;
  contentType: string;
  specVersion: string | null;
  /** `development` for Ossie 0.3 (an unreleased, mutable upstream version). */
  specStatus: 'released' | 'development' | null;
  /** Against the pinned JSON Schema of that version; null when the header is absent. */
  schemaValid: boolean | null;
  /** 0.3 only: mappings that could not carry information portably. */
  lossyMappings: number | null;
}

/**
 * `POST /semantic-models/:id/import`. A dry run needs no version; applying
 * sends `If-Match: "<modelVersion>"`.
 */
export function importSemanticModel(modelId: string, body: ImportBody, modelVersion?: number): Promise<ImportResult> {
  return api.post<ImportResult>(
    `/semantic-models/${modelId}/import`,
    body,
    modelVersion !== undefined ? { headers: { 'If-Match': `"${modelVersion}"` } } : undefined,
  );
}

/** `POST /semantic-models/import`: a new model from a document; a dry run stores nothing. */
export function importNewSemanticModel(body: NewModelImportBody): Promise<NewModelImportResult> {
  return api.post<NewModelImportResult>('/semantic-models/import', body);
}

/**
 * `POST /semantic-models/:id/validate`. Without a document the stored model
 * is checked and its Ossie result stored; with one (the YAML tab's unsaved
 * text) that text is checked and nothing is stored.
 */
export function validateSemanticModelDocument(
  modelId: string,
  body?: { document: string | Record<string, unknown>; format?: InterchangeFormat },
): Promise<ValidateResult> {
  return api.post<ValidateResult>(`/semantic-models/${modelId}/validate`, body ?? {});
}

function attachmentName(header: string | null, fallback: string): string {
  const match = header ? /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header) : null;
  return match ? decodeURIComponent(match[1]) : fallback;
}

/** `GET /semantic-models/:id/export?format=&spec=`: the document and what its headers say. */
export async function exportSemanticModel(modelId: string, format: InterchangeFormat, spec: ExportSpec): Promise<ExportedModelFile> {
  const response = await api.getRaw(`/semantic-models/${modelId}/export?format=${format}&spec=${spec}`);
  const h = response.headers;
  const valid = h.get('X-Ossie-Schema-Valid');
  const lossy = h.get('X-Ossie-Lossy-Mappings');
  const status = h.get('X-Ossie-Spec-Status');
  return {
    text: await readBody(() => response.text()),
    fileName: attachmentName(h.get('Content-Disposition'), `semantic_model.${format}`),
    contentType: h.get('Content-Type') ?? (format === 'json' ? 'application/json' : 'application/yaml'),
    specVersion: h.get('X-Ossie-Spec-Version'),
    specStatus: status === 'released' || status === 'development' ? status : null,
    schemaValid: valid === 'true' ? true : valid === 'false' ? false : null,
    lossyMappings: lossy !== null && lossy !== '' && Number.isFinite(Number(lossy)) ? Number(lossy) : null,
  };
}

/** The tab of the model page where an element kind is reviewed. */
export function elementTab(kind: ElementKind): 'datasets' | 'relationships' | 'metrics' {
  if (kind === 'relationship') return 'relationships';
  if (kind === 'metric') return 'metrics';
  return 'datasets';
}

/** A link to an element on the model page: its tab, with `?element=<key>`. */
export function elementLink(modelId: string, element: { kind: ElementKind; key: string }): string {
  return `/semantic-models/${modelId}/${elementTab(element.kind)}?element=${encodeURIComponent(element.key)}`;
}

/** Words for the source check: never "passed" unless every source was looked up and found. */
export function sourceCheckSentence(s: SourceCheck, several = false): { severity: 'success' | 'warning' | 'info'; text: string } {
  const n = (k: number, word: string) => `${k.toLocaleString('en-US')} ${word}${k === 1 ? '' : 's'}`;
  const where = several ? 'the connections' : 'the connection';
  if (s.status === 'skipped') {
    const why =
      s.reason === 'no_datasets'
        ? 'the document has no datasets'
        : s.reason === 'discovery_unavailable'
          ? several
            ? 'the connections could not be reached'
            : 'the connection could not be reached'
          : 'the structure is not valid';
    return { severity: 'info', text: `Dataset sources were not checked: ${why}.` };
  }
  if (s.status === 'inconclusive') {
    const found = s.checked - s.missing.length;
    return {
      severity: 'warning',
      text: `Source check inconclusive: ${n(s.unchecked.length, 'source')} could not be looked up${s.missing.length ? `, ${n(s.missing.length, 'source')} not found` : ''}${found > 0 ? `, ${found.toLocaleString('en-US')} found` : ''}.`,
    };
  }
  if (s.missing.length > 0) return { severity: 'warning', text: `${n(s.missing.length, 'dataset source')} not found on ${where}.` };
  return { severity: 'success', text: `All ${n(s.checked, 'dataset source')} found on ${where}.` };
}
