/**
 * CH.6 (#1167): why a state of the past cannot come back, in one place for a
 * restore of one element and of a whole model (docs/specs/CHANGE-HISTORY.md,
 * "Restore of one element"). A dry run lists the refusals; applying answers
 * the first one. They name elements, tables and columns, never a formula, a
 * query or a description.
 */
import { HttpException } from '@nestjs/common';
import { HistoryUnreadableError } from '../../change-history/change-store';
import { HistoryStateError } from '../../change-history/change-types';
import { ElementDocumentError, extractElements, insertElement, type ElementKind } from '../elements/element-document';
import type { LocatedProblem } from '../interchange/import-document';
import { isQueryDataset, statedSourceKey } from '../sources/dataset-source';
import { connectionOfDataset, type RunSource } from '../sources/run-sources';

type Obj = Record<string, any>;

export const RESTORE_REFUSALS = {
  RESTORE_PARENT_MISSING: 409,
  RESTORE_REFERENCE_MISSING: 409,
  RESTORE_COLUMN_MISSING: 409,
  RESTORE_NAME_TAKEN: 409,
  RESTORE_SOURCE_MISSING: 422,
  RESTORE_INVALID: 422,
  RESTORE_ELEMENT_ABSENT: 409,
  RESTORE_NOTHING_TO_CHANGE: 409,
  HISTORY_UNREADABLE: 409,
  RUN_IN_PROGRESS: 409,
  QUERY_DATASETS_DISABLED: 403,
  CONNECTION_ACCESS_REQUIRED: 403,
  QUERY_NOT_READ_ONLY: 422,
  QUERY_TABLE_NOT_FOUND: 422,
  QUERY_TOO_LONG: 422,
  QUERY_FAILS: 422,
  PRIMARY_KEY_REQUIRED: 422,
} as const;

export type RestoreRefusalCode = keyof typeof RESTORE_REFUSALS;

export interface RestoreRefusal {
  code: RestoreRefusalCode;
  message: string;
  details: Obj;
}

export const refusal = (code: RestoreRefusalCode, message: string, details: Obj = {}): RestoreRefusal => ({ code, message, details });

/** The answer of a restore that is refused. */
export const refusalException = ({ code, message, details }: RestoreRefusal): HttpException =>
  new HttpException({ code, message, details }, RESTORE_REFUSALS[code]);

const parentMissing = (missing: readonly string[]) =>
  refusal('RESTORE_PARENT_MISSING', `The dataset ${missing.join(', ')} is not in the model. Restore it first`, { missing: [...missing] });

const referenceMissing = (missing: readonly string[]) =>
  refusal('RESTORE_REFERENCE_MISSING', `The older version uses ${missing.join(', ')}, which is not in the model`, { missing: [...missing] });

const nameTaken = (kind: string, key: string, pointer = '/name') =>
  refusal('RESTORE_NAME_TAKEN', pointer === '/source' ? `The dataset ${key} already uses this table or query` : `Another ${kind} is named ${key}`, { kind, key, pointer });

/** Another element has the name, in the model or as a rejected one. */
export const refuseTakenName = (kind: string, key: string): RestoreRefusal => nameTaken(kind, key);

/**
 * What the older version of an element needs and `document` does not have: the
 * dataset of a field or of a dataset's metric, the ends of a relationship. What
 * a formula names is told by its check (`refusalOfCheck`).
 */
export function missingParts(document: unknown, kind: ElementKind, fragment: Obj, dataset?: string): RestoreRefusal[] {
  if ((kind === 'field' || kind === 'metric') && dataset !== undefined) {
    return extractElements(document).some((e) => e.kind === 'dataset' && e.key === dataset) ? [] : [parentMissing([dataset])];
  }
  if (kind !== 'relationship') return [];
  try {
    // Under a name that no relationship has: only what the join names is asked
    insertElement(document, { kind, key: '\u0000', index: 0, fragment: { ...fragment, name: '\u0000' } });
    return [];
  } catch (error) {
    if (!(error instanceof ElementDocumentError) || error.reason !== 'parent_missing') throw error;
    const datasets = error.keys.filter((k) => k === fragment.from || k === fragment.to);
    const fields = error.keys.filter((k) => !datasets.includes(k));
    return [...(datasets.length > 0 ? [parentMissing(datasets)] : []), ...(fields.length > 0 ? [referenceMissing(fields)] : [])];
  }
}

/** The table of a dataset is on a connection the model no longer reads, or on one that cannot be told. The sources of a query are told by its rules. */
export function missingSource(dataset: Obj, sources: readonly RunSource[]): RestoreRefusal[] {
  if (isQueryDataset(dataset, sources)) return [];
  const key = statedSourceKey(dataset);
  if (key === null ? connectionOfDataset(dataset, sources) : sources.some((s) => s.key === key)) return [];
  return [refusal('RESTORE_SOURCE_MISSING', 'The model no longer reads the connection of this dataset', { dataset: dataset.name, ...(key === null ? {} : { sourceKey: key }) })];
}

/** Every dataset of a document whose connection the model does not read. */
export const missingSourcesOf = (document: unknown, sources: readonly RunSource[]): RestoreRefusal[] =>
  extractElements(document).flatMap((e) => (e.kind === 'dataset' ? missingSource(e.fragment, sources) : []));

/** The problems of the query rules of a document (`checkChangedQueries`), one refusal per code. */
export function refusalsOfQueries(problems: readonly LocatedProblem[]): RestoreRefusal[] {
  return [...new Set(problems.map((p) => p.code ?? ''))].map((code) => {
    const own = problems.filter((p) => (p.code ?? '') === code);
    const details = { problems: own.slice(0, 100), truncated: own.length > 100 };
    if (code === 'SOURCE_REQUIRED') return refusal('RESTORE_SOURCE_MISSING', own[0].message, details);
    return refusal(SAME_CODE.includes(code) ? (code as RestoreRefusalCode) : 'RESTORE_INVALID', own[0].message, details);
  });
}

/** The outcome of a check of an element of the create and replace. */
interface CheckOutcome {
  status: string;
  reasonCode: string | null;
  evidence: Obj;
}

const COLUMN_GONE: readonly string[] = ['SOURCE_NOT_FOUND', 'COLUMN_NOT_FOUND', 'QUERY_COLUMN_MISSING'];

/** The check says that the element cannot work: its table or column is gone, or its formula names a field that the model does not have. */
export function refusalOfCheck(kind: ElementKind, check: CheckOutcome): RestoreRefusal | null {
  if (check.status !== 'failed') return null;
  const missing: string[] = Array.isArray(check.evidence.missingColumns) ? check.evidence.missingColumns : [];
  if (kind === 'metric') return check.reasonCode === 'column_missing' ? referenceMissing(missing) : null;
  if (kind === 'relationship' || !COLUMN_GONE.includes(check.reasonCode ?? '')) return null;
  return columnMissing(missing, check.reasonCode);
}

const columnMissing = (missing: readonly string[], reason: string | null) =>
  refusal(
    'RESTORE_COLUMN_MISSING',
    missing.length > 0 ? `The data source no longer has the column ${missing.join(', ')}` : 'The data source no longer has the table',
    { missing: [...missing], reason },
  );

/** Refusals of the usual write that a restore answers under the same code. */
const SAME_CODE: readonly string[] = ['CONNECTION_ACCESS_REQUIRED', 'QUERY_DATASETS_DISABLED', 'QUERY_NOT_READ_ONLY', 'QUERY_TABLE_NOT_FOUND', 'QUERY_TOO_LONG', 'QUERY_FAILS', 'PRIMARY_KEY_REQUIRED'];

/**
 * The refusal that an error of the write path or of the history stands for.
 * Null for one that says nothing about the element (a stale version, a rate
 * limit, a data source that does not answer): the caller throws it on.
 */
export function refusalOf(error: unknown): RestoreRefusal | null {
  if (error instanceof HistoryUnreadableError || error instanceof HistoryStateError) {
    return refusal('HISTORY_UNREADABLE', 'The version cannot be read back exactly');
  }
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse() as { code?: string; message?: string; details?: Obj };
  const { code = '', message = '', details = {} } = typeof body === 'object' ? body : {};
  if (SAME_CODE.includes(code)) return refusal(code as RestoreRefusalCode, message, details);
  switch (code) {
    case 'ELEMENT_EXISTS':
      return nameTaken(details.kind, details.key, details.pointer);
    case 'DATASET_NOT_FOUND':
      return parentMissing(details.dataset ? [details.dataset] : []);
    case 'QUERY_DROPS_FIELDS':
      return columnMissing(details.fields ?? [], code);
    case 'SOURCE_REQUIRED':
      if (details.sourceKeys?.length > 1) {
        return refusal('RESTORE_SOURCE_MISSING', 'The older version does not say which connection of the model this dataset reads, and it cannot be told. Add the dataset again and choose its connection', details);
      }
      return refusal('RESTORE_SOURCE_MISSING', 'The model no longer reads the connection of this dataset', details);
    case 'SOURCE_NOT_FOUND':
    case 'UNKNOWN_SOURCE':
      return refusal('RESTORE_SOURCE_MISSING', 'The model no longer reads the connection of this dataset', details);
    case 'MODEL_INVALID':
    case 'OSSIE_SCHEMA_INVALID':
    case 'DOMAINS_INVALID':
      return refusal('RESTORE_INVALID', 'The model would not be valid with the older version', details);
    case 'HISTORY_UNREADABLE':
    case 'RUN_IN_PROGRESS':
      return refusal(code, message, details);
    default:
      return null;
  }
}
