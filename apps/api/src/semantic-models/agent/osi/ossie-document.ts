import { KnectaMoveSummary, moveKnectaDataToExtensions } from './knecta-extensions';
import { OSSIE_SPEC_VERSION, OssieSchemaResult, validateOssieDocument } from './ossie-schema-validator';

/** What `prepareOssieDocument` changed. Recorded so no normalization is silent. */
export interface OssieNormalization {
  /** The root had no `version`; `"0.1.1"` was added. */
  versionAdded: boolean;
  /** Knecta-only values moved from `ai_context` (or the dataset top) into the Knecta extension. */
  knectaValuesMoved: KnectaMoveSummary;
}

export interface CheckedOssieDocument {
  /** The normalized copy (the input is never mutated). */
  document: Record<string, unknown>;
  normalization: OssieNormalization;
  schema: OssieSchemaResult;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Deterministic normalization applied before every write (SMQ.4): adds the
 * root `version` when it is missing (every Knecta model is 0.1.1) and moves
 * Knecta-only values into the extensions block. Nothing else is changed: any
 * other non-conforming key is left for the schema to report.
 */
export function prepareOssieDocument(input: unknown): { document: unknown; normalization: OssieNormalization } {
  const normalization: OssieNormalization = { versionAdded: false, knectaValuesMoved: { elements: 0, values: 0 } };
  if (!isObject(input)) return { document: input, normalization };
  let document: Record<string, unknown> = JSON.parse(JSON.stringify(input));
  if (document.version === undefined) {
    document = { version: OSSIE_SPEC_VERSION, ...document };
    normalization.versionAdded = true;
  }
  normalization.knectaValuesMoved = moveKnectaDataToExtensions(document);
  return { document, normalization };
}

/** Normalize, then validate against the vendored Ossie schema. */
export function checkOssieDocument(input: unknown): CheckedOssieDocument {
  const { document, normalization } = prepareOssieDocument(input);
  return {
    document: document as Record<string, unknown>,
    normalization,
    schema: validateOssieDocument(document),
  };
}

/** The `semantic_models` spec columns for a checked document (Prisma data). */
export function ossieSpecColumns(checked: CheckedOssieDocument, at: Date = new Date()) {
  return {
    specVersion: checked.schema.specVersion,
    specValid: checked.schema.valid,
    specProblems: checked.schema.problems as unknown as object,
    specValidatedAt: at,
  };
}
