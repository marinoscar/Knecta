/**
 * Excel export, check and import (epic #1257, docs/specs/EXCEL-WORKBOOKS.md).
 * Every route is under a base path, so the same calls serve a semantic model
 * (`/semantic-models/:id/excel`), a new model (`/semantic-models/excel`) and
 * a business ontology (`/ontologies/:id/business/excel`). The YAML or JSON file
 * of each has the same jobs under `document` in place of `excel`.
 *
 * The export, check and import are background jobs: their `GET` is the source
 * of truth, and a 404 means the job is no longer kept (24 hours).
 */
import { saveBlob } from '../utils/saveBlob';
import { api } from './api';
import { hasErrorStatus } from './errorCodes';
import { errorFromResponse, readBody, readJson, uploadWithSession } from './http';
import { announceWork } from './workStarted';
import type { ImportImpact, LossyMapping, SourceCheck, SourceMapping } from './semanticModelInterchange';
import type { SemanticModelSource } from '../types';
import type { JobProgressView } from '../types/jobProgress';

export type ExcelJobKind = 'export' | 'check' | 'import';
export type ExcelImportMode = 'merge' | 'replace';

/** Where the routes of one subject are. `template` belongs to the layer, not to the subject. */
export interface ExcelRoutes {
  base: string;
  template: string;
  /** The template's name when the answer states none. */
  templateName?: string;
}

export const modelExcelRoutes = (modelId: string): ExcelRoutes => ({ base: `/semantic-models/${modelId}/excel`, template: '/semantic-models/excel/template' });
export const newModelExcelRoutes: ExcelRoutes = { base: '/semantic-models/excel', template: '/semantic-models/excel/template' };

/** A semantic model's YAML or JSON file. There is no starter file. */
export const modelFileRoutes = (modelId: string): ExcelRoutes => ({ base: `/semantic-models/${modelId}/document`, template: '' });
export const newModelFileRoutes: ExcelRoutes = { base: '/semantic-models/document', template: '' };

export const ontologyExcelRoutes = (ontologyId: string): ExcelRoutes => ({
  base: `/ontologies/${ontologyId}/business/excel`,
  template: '/ontologies/excel/template',
  templateName: 'knecta-ontology-template.xlsx',
});

/** An ontology's YAML or JSON file: the same jobs under `document`, with a starter file as its template. */
export const ontologyFileRoutes = (ontologyId: string): ExcelRoutes => ({
  base: `/ontologies/${ontologyId}/business/document`,
  template: '/ontologies/business/template?format=yaml',
  templateName: 'knecta-ontology-starter.yaml',
});

/** What an import does with data links that fit; of another semantic model they are left out unless asked. */
export type DataLinkChoice = 'use_fitting' | 'leave_out';

export interface DataLinkReport {
  state: 'none_in_file' | 'no_model' | 'same' | 'other' | 'unknown';
  file: { name: string; version: number | null } | null;
  here: { name: string; version: number } | { hidden: true } | null;
  concepts: number;
  links: number;
  fit: number;
  notFitting: { concept: string; column: string; value: string; reason: string }[];
}

export interface ExcelRowChange {
  kind: string;
  key: string;
  previousKey?: string | null;
  /** What people call it (`Sales order › Order total`), and what they called it before a rename. */
  title?: string | null;
  previousTitle?: string | null;
  change: 'added' | 'changed' | 'renamed' | 'removed';
  fields: string[];
  sheet: string;
  row: number | null;
  changedSince: boolean;
  followed?: { relationships?: number; metrics?: number } | null;
  /** Of an ontology: the display name of the concept of the row. */
  concept?: string | null;
  /** Of an added concept: the name of its domain, or null. */
  domain?: string | null;
  /** Of an added domain. */
  description?: string | null;
  /** Of an ontology, when the API states them: an attribute's kind and a relationship's verb. */
  valueKind?: string | null;
  verb?: string | null;
}

export interface ExcelRowProblem {
  severity: 'error' | 'warning';
  code: string;
  sheet: string | null;
  row: number | null;
  column: string | null;
  message: string;
  /** Of an ontology, when the API states them: the concept's display and technical name. */
  concept?: string | null;
  conceptKey?: string | null;
  /** Of a YAML or JSON semantic model: where in the document, which check, and the element. */
  pointer?: string;
  source?: 'ossie' | 'knecta' | 'parse';
  element?: { kind: 'dataset' | 'field' | 'relationship' | 'metric'; key: string };
  document?: 'result';
}

export interface ExcelKindCounts {
  added: number;
  changed: number;
  renamed: number;
  removed: number;
  unchanged: number;
}

export interface ExcelOutdated {
  fileVersion: number;
  currentVersion: number;
  changedBy: { displayName: string | null; at: string }[];
  changedByTotal: number;
  /** False: what changed since is not known, and no row is marked. */
  marked: boolean;
}

/** The report of a completed `check` or `import` job. */
export interface ExcelReport {
  kind?: string;
  mode?: ExcelImportMode | null;
  valid: boolean;
  file: { name: string; exportedAt?: string | null; version?: number | null; sameSubject?: boolean; rows?: number | null };
  outdated?: ExcelOutdated | null;
  counts?: Record<string, ExcelKindCounts> | null;
  changes?: ExcelRowChange[];
  changesTotal?: number;
  problems?: ExcelRowProblem[];
  problemsTotal?: number;
  sources?: SourceCheck | null;
  /** Of an ontology: the data links of the file, and with Replace the removed concepts that have data. */
  dataLinks?: DataLinkReport;
  losingData?: string[];
  /** Of a semantic model: what the file takes from its ontologies. A new model and older jobs have none. */
  impact?: ImportImpact;
  /** A new model only: what the check was asked. */
  choices?: (NewModelExcelFields & { name: string }) | null;
  /** A new model only: sources of the file with no connection. The key "" is `defaultSource`: datasets that name none. */
  unmapped?: { key: string; datasets: string[]; databases: string[] }[] | null;
  /** A new model only: a source given one database for several. */
  severalDatabases?: { key: string; databases: string[] }[] | null;
  modelSources?: SemanticModelSource[];
  sourceMapping?: SourceMapping;
  databasesChanged?: { from: string; to: string; datasets: number }[];
  /** Of a YAML or JSON semantic model: the Ossie version, what of it is left out and what was fixed. */
  specVersion?: string;
  lossy?: LossyMapping[];
  fixedIssues?: string[];
  /** The model's own properties change; anything at all changes. */
  modelChanged?: boolean;
  documentChanged?: boolean;
  /** Of an existing model: the `sourceMap` the check was given. */
  modelSourceMap?: Record<string, string>;
  /** Of a job that ended `source_unavailable`: the connections that did not answer. */
  unavailable?: { connectionId: string; connectionName: string }[];
  /** Of an import: the version it made, and how many new elements wait for a review. */
  modelVersion?: number | null;
  needsReview?: number | null;
}

export interface ExcelJob {
  jobId: string;
  kind: ExcelJobKind;
  progress: JobProgressView;
  report: ExcelReport | null;
  file: { name: string; size: number; version: number | null; availableUntil: string } | null;
  /** Of a job of a new model, once the model exists. */
  semanticModelId?: string;
}

export type ExcelJobStarted = Pick<ExcelJob, 'jobId' | 'progress'>;

export interface NewModelExcelFields {
  name?: string;
  sourceMap?: Record<string, { connectionId: string; database: string | null }>;
  defaultSource?: { connectionId: string; database: string | null };
}

const nullWhenNotFound = (err: unknown): null => {
  if (hasErrorStatus(err, 404)) return null;
  throw err;
};

/** An answer that is not a job (an older API, a stand-in) is no job. */
const asJob = (body: ExcelJob | null): ExcelJob | null => (body?.jobId && body.progress ? body : null);

export const getExcelJob = (routes: ExcelRoutes, jobId: string): Promise<ExcelJob | null> =>
  api.get<ExcelJob>(`${routes.base}/jobs/${jobId}`).then(asJob, nullWhenNotFound);

export const getLatestExcelJob = (routes: ExcelRoutes, kind: ExcelJobKind): Promise<ExcelJob | null> =>
  api.get<ExcelJob>(`${routes.base}/jobs/latest?kind=${kind}`).then(asJob, nullWhenNotFound);

export const startExcelExport = (routes: ExcelRoutes): Promise<ExcelJobStarted> => api.post(`${routes.base}/export`);

export const cancelExcelJob = (routes: ExcelRoutes, jobId: string): Promise<ExcelJobStarted> => api.post(`${routes.base}/jobs/${jobId}/cancel`);

export const startExcelImport = (routes: ExcelRoutes, body: { checkJobId: string; acceptOutdated?: boolean; dataLinks?: DataLinkChoice } & NewModelExcelFields): Promise<ExcelJobStarted> =>
  api.post(`${routes.base}/import`, body);

/** Upload a file, or name an earlier check whose file is read again (`checkJobId`). */
export async function startExcelCheck(
  routes: ExcelRoutes,
  /** `sourceMap` is a connection and database for a new model, and a source key of the model for an existing one. */
  input: { file?: File; mappingFile?: File; checkJobId?: string; mode?: ExcelImportMode } & Omit<NewModelExcelFields, 'sourceMap'> & {
      sourceMap?: NewModelExcelFields['sourceMap'] | Record<string, string>;
    },
): Promise<ExcelJobStarted> {
  const form = new FormData();
  // Fields before the file: a streaming reader of the body sees them first
  if (input.mode) form.append('mode', input.mode);
  if (input.name !== undefined) form.append('name', input.name);
  if (input.checkJobId) form.append('checkJobId', input.checkJobId);
  if (input.sourceMap) form.append('sourceMap', JSON.stringify(input.sourceMap));
  if (input.defaultSource) form.append('defaultSource', JSON.stringify(input.defaultSource));
  if (input.file) form.append('file', input.file);
  if (input.mappingFile) form.append('mappingFile', input.mappingFile);
  const endpoint = `${routes.base}/check`;
  const response = await uploadWithSession(api, endpoint, form, () => undefined);
  if (!response.ok) throw await errorFromResponse(response);
  announceWork(endpoint, response.status);
  return readJson<ExcelJobStarted>(response);
}

function attachmentName(header: string | null, fallback: string): string {
  const match = header ? /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header) : null;
  if (!match) return fallback;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

async function download(endpoint: string, fallback: string): Promise<string> {
  const response = await api.getRaw(endpoint);
  const name = attachmentName(response.headers.get('Content-Disposition'), fallback);
  saveBlob(await readBody(() => response.blob()), name);
  return name;
}

/** The workbook of a completed export. Returns the name it was saved as. */
export const downloadExcelFile = (routes: ExcelRoutes, jobId: string, fileName: string): Promise<string> => download(`${routes.base}/jobs/${jobId}/file`, fileName);

export const downloadExcelTemplate = (routes: ExcelRoutes): Promise<string> => download(routes.template, routes.templateName ?? 'knecta-semantic-model-template.xlsx');
