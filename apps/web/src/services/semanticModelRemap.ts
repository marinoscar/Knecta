/**
 * OD.16 (#584): point a field at another column of its table
 * (`POST /semantic-models/:id/elements/:elementId/remap`). The dry run and
 * the apply answer the same shape; only the apply writes. Both send
 * `If-Match`, so a preview of an older model is refused too.
 */
import { api, ApiError } from './api';
import { accessSentence } from './errorCodes';
import { NO_WAREHOUSE_SENTENCE, UNITY_CATALOG_SENTENCE } from './catalogFailure';
import { STALE_VERSION_MESSAGE, isStaleVersion } from './semanticModelElements';

/** A dependent element; `elementId` is null when it has no review row yet. */
export interface RemapElementRef {
  elementId: string | null;
  key: string;
}

export interface FieldRemapResult {
  /** The current version on a dry run, the new one after an apply. */
  modelVersion: number;
  field: { elementId: string; key: string; dataset: string; name: string };
  from: string;
  to: string;
  /** The stored type; null when the field had none. */
  typeFrom: string | null;
  typeTo: string;
  /** `unknown`: the two types could not be compared, or the new one has another meaning. */
  typeChange: 'compatible' | 'unknown';
  dependents: {
    relationships: RemapElementRef[];
    /** `rewritten`: the formula names the new column. `needsEdit`: it may name the old one and is left as it is. */
    metrics: (RemapElementRef & { rewritten: boolean; needsEdit: boolean })[];
    /** Computed fields that use this one. Never rewritten. */
    fields: (RemapElementRef & { needsEdit: true })[];
    /** Empty without `ontologies:read`; the count is always given. */
    concepts: { id: string; ontologyId: string; name: string }[];
    conceptCount: number;
    /** Their SQL is not changed. Empty without `ontologies:read`; the count is always given. */
    verifiedQueries: { id: string; ontologyId: string; question: string; unread?: true }[];
    verifiedQueryCount: number;
  };
}

function send(modelId: string, elementId: string, toColumn: string, modelVersion: number, dryRun: boolean): Promise<FieldRemapResult> {
  return api.post<FieldRemapResult>(
    `/semantic-models/${modelId}/elements/${elementId}/remap`,
    { toColumn, ...(dryRun ? { dryRun: true } : {}) },
    { headers: { 'If-Match': `"${modelVersion}"` } },
  );
}

/** What a remap would do. Writes nothing. */
export const previewFieldRemap = (modelId: string, elementId: string, toColumn: string, modelVersion: number) =>
  send(modelId, elementId, toColumn, modelVersion, true);

/** Apply the remap. */
export const applyFieldRemap = (modelId: string, elementId: string, toColumn: string, modelVersion: number) =>
  send(modelId, elementId, toColumn, modelVersion, false);

const CATALOG_REASON: Record<string, string> = {
  permission_denied: 'The connection may not read the columns of this table, so nothing was changed. Ask the owner of the connection for access, then try again.',
  no_warehouse: `The columns could not be read, so nothing was changed. ${NO_WAREHOUSE_SENTENCE}`,
  unity_catalog_required: `The columns could not be read, so nothing was changed. ${UNITY_CATALOG_SENTENCE}`,
  unsupported_engine: 'Knecta cannot list the columns of this kind of data source, so the field cannot be remapped here. Edit its expression instead.',
  table_not_listed: 'The table of this field was not found in the data source, so nothing was changed. It may have been removed, renamed or hidden from the connection.',
  source_unknown:
    'The model does not say which of its connections the table of this field is on, so its columns cannot be read and nothing was changed. Regenerate the table, or import the model again, to set its connection.',
  no_table: 'The table of this field does not name a table of the database, so the field cannot be remapped.',
};

/** Words for every refusal of the remap route; the API's own message for a code this list does not know. */
export function remapErrorMessage(err: unknown, toColumn: string): string {
  if (isStaleVersion(err)) return STALE_VERSION_MESSAGE;
  if (!(err instanceof ApiError)) return err instanceof Error ? err.message : 'The field could not be remapped';
  const details = (err.details ?? {}) as { fields?: string[]; typeFrom?: string | null; typeTo?: string; reason?: string };
  switch (err.code) {
    case 'NOT_A_FIELD':
      return 'Only a field can be pointed at another column.';
    case 'COMPUTED_FIELD':
      return 'This field is computed by an expression, so it has no single source column. Edit its expression instead.';
    case 'COLUMN_UNCHANGED':
      return `The field already uses the column ${toColumn}. Choose another one.`;
    case 'ELEMENT_NOT_FOUND':
      return 'This field is no longer in the model.';
    case 'ELEMENT_NOT_IN_MODEL':
      return 'This field was rejected, so it is not in the model. Reopen it first, then remap it.';
    case 'COLUMN_NOT_FOUND':
      return `The table has no column ${toColumn} any more, or the connection may not read it. Read the columns again and choose another one.`;
    case 'COLUMN_IN_USE':
      return details.fields?.length
        ? `The field ${details.fields.join(', ')} already uses the column ${toColumn}. Choose another column.`
        : `Another field already uses the column ${toColumn}. Choose another column.`;
    case 'TYPE_INCOMPATIBLE':
      return details.typeTo
        ? `The column ${toColumn} is ${details.typeTo}, which does not fit the type of the field${details.typeFrom ? ` (${details.typeFrom})` : ''}. Choose another column.`
        : `The type of the column ${toColumn} does not fit the field. Choose another column.`;
    case 'CATALOG_UNAVAILABLE':
      return CATALOG_REASON[details.reason ?? ''] ?? 'The columns could not be read from the data source, so nothing was changed. Check the connection, then try again.';
    case 'BULK_TIMEOUT':
      return 'The change took too long, so nothing was changed. Try again.';
    case 'PRECONDITION_REQUIRED':
      return 'The version of the model was not sent, so nothing was changed. Reload and try again.';
    case 'MODEL_INVALID':
    case 'OSSIE_SCHEMA_INVALID':
      return 'The model would not be valid with this change, so nothing was changed.';
    default:
      if (err.status === 403) return accessSentence(err.code) ?? 'You need the semantic model write permission to remap a field.';
      return err.message;
  }
}
