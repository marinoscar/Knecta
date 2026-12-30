/**
 * What an exported Ossie ontology or mapping document says about where it came
 * from (OSL.8, #1511). The ontology has it in the annotation `knecta:export`,
 * the mapping in Knecta's entry of `nonportable_extensions`. An import takes it
 * out before anything is validated, compared, hashed or stored.
 */
import type { FileModelFacts } from './data-links';

export const EXPORT_ANNOTATION = 'knecta:export';
const VENDOR = 'KNECTA';

export interface ExportFacts {
  ontologyId: string | null;
  layerVersion: number | null;
  exportedAt: string | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const number = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const factsOf = (data: unknown): ExportFacts | null =>
  isObject(data)
    ? { ontologyId: text(data.ontology_id), layerVersion: number(data.layer_version), exportedAt: text(data.exported_at) }
    : null;

/** The annotation of an ontology document. */
export function exportAnnotation(ontologyId: string, layerVersion: number, exportedAt: Date) {
  return { ontology_id: ontologyId, layer_version: layerVersion, exported_at: exportedAt.toISOString() };
}

/** The document with the annotation added. */
export function withExportAnnotation<T extends { annotations?: Record<string, unknown> }>(doc: T, facts: ReturnType<typeof exportAnnotation>): T {
  return { ...doc, annotations: { ...doc.annotations, [EXPORT_ANNOTATION]: facts } };
}

/** Takes the annotation out of a parsed ontology document, leaving the given one as it is. */
export function takeExportFacts(document: unknown): { document: unknown; facts: ExportFacts | null } {
  if (!isObject(document) || !isObject(document.annotations) || !(EXPORT_ANNOTATION in document.annotations)) {
    return { document, facts: null };
  }
  const { [EXPORT_ANNOTATION]: found, ...rest } = document.annotations;
  const { annotations: _annotations, ...others } = document;
  return { document: Object.keys(rest).length > 0 ? { ...others, annotations: rest } : others, facts: factsOf(found) };
}

/** Knecta's entry of a mapping document's `nonportable_extensions`. */
export function mappingExtension(facts: ReturnType<typeof exportAnnotation>, model: { id: string; name: string; version: number } | null) {
  return {
    vendor_name: VENDOR,
    data: {
      ...facts,
      ...(model ? { semantic_model_id: model.id, semantic_model_name: model.name, semantic_model_version: model.version } : {}),
    },
  };
}

export function mappingFacts(mapping: unknown): { export: ExportFacts | null; model: FileModelFacts | null } {
  const list = isObject(mapping) && Array.isArray(mapping.nonportable_extensions) ? mapping.nonportable_extensions : [];
  const data = list.find((e): e is Record<string, unknown> => isObject(e) && e.vendor_name === VENDOR)?.data;
  if (!isObject(data)) return { export: null, model: null };
  const model = {
    id: text(data.semantic_model_id),
    name: text(data.semantic_model_name),
    version: number(data.semantic_model_version),
  };
  return { export: factsOf(data), model: model.id !== null || model.name !== null ? model : null };
}
