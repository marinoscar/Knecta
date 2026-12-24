/**
 * OS3.5 (#768): an import document of either Ossie version, read as the 0.1.1
 * shape the import works on. Pure: no database, no logging.
 */
import { exportToOssie03, importFromOssie03, OSSIE_03_SPEC_VERSION, toOssie03Pointer, validateOssie03Document } from '../agent/osi/ossie-03';
import type { Ossie03ImportFinding } from '../agent/osi/ossie-03';
import { checkOssieDocument } from '../agent/osi/ossie-document';
import { OSSIE_SPEC_VERSION, OssieSchemaResult } from '../agent/osi/ossie-schema-validator';
import { definitionOf, stableJson } from '../elements/element-document';
import { SourceRef, sameTableSource } from '../sources/dataset-source';
import { LocatedProblem, checkDocument, elementAtPointer, mapImportSources } from './import-document';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Something of a 0.3 document that Knecta cannot carry, so that it is left out. */
export type LossyMapping = Omit<Ossie03ImportFinding, 'lossy'>;

export interface ReadDocument {
  /** The version of the document as given. */
  specVersion: string;
  /** The document in the 0.1.1 shape; null when `problems` keep it from being read. */
  document: Obj | null;
  /** The 0.3 schema result; null for a 0.1.1 document, which `checkDocument` checks. */
  schema: OssieSchemaResult | null;
  /** 0.3 schema problems, or else what of the document 0.1.1 cannot say. They point into the document as given. */
  problems: LocatedProblem[];
  lossy: LossyMapping[];
  /** From a JSON Pointer into `document` to one into the document as given. */
  pointerOf: (pointer: string) => string;
}

/** A document that is in the 0.1.1 shape already, such as the stored one. */
export function readAsStored(document: Obj): ReadDocument {
  return { specVersion: OSSIE_SPEC_VERSION, document, schema: null, problems: [], lossy: [], pointerOf: (p) => p };
}

/** Read a document `parseImportDocument` returned. */
export function readImportDocument(input: Obj): ReadDocument {
  if (input.version !== OSSIE_03_SPEC_VERSION) return readAsStored(input);
  const read = { specVersion: OSSIE_03_SPEC_VERSION, document: null, lossy: [], pointerOf: (p: string) => p };
  const schema = validateOssie03Document(input);
  if (!schema.valid) {
    // Both versions name their elements the same way below the root
    const wrapped = { semantic_model: [input] };
    const problems = schema.problems.map((p) => ({
      source: 'ossie' as const,
      severity: 'error' as const,
      pointer: p.pointer,
      message: p.message,
      element: elementAtPointer(wrapped, `/semantic_model/0${p.pointer}`),
    }));
    return { ...read, schema, problems };
  }
  const adapted = importFromOssie03(input);
  return {
    ...read,
    schema,
    document: adapted.problems.length === 0 ? adapted.document : null,
    problems: adapted.problems.map((p) => ({ source: 'knecta', severity: 'error', ...p })),
    lossy: adapted.findings.filter((f) => f.lossy).map(({ lossy: _lossy, ...finding }) => finding),
    pointerOf: (pointer) => toOssie03Pointer(pointer, adapted),
  };
}

/** Problems of the 0.1.1 shape, located in the document as given. */
export function relocate(problems: readonly LocatedProblem[], { pointerOf }: ReadDocument): LocatedProblem[] {
  return problems.map((p) => {
    const pointer = pointerOf(p.pointer);
    // A structural message starts with the place of a metric, which moves when one before it is left out
    const metric = /^\/metrics\/(\d+)/.exec(pointer);
    return { ...p, pointer, ...(metric ? { message: p.message.replace(/^Metric\[\d+\]/, `Metric[${metric[1]}]`) } : {}) };
  });
}

/**
 * The document read from a 0.3 one, with everything it says as the stored
 * model does in the words of the stored model. The 0.3 shape has no place for
 * some of them (the database a `source` leaves out, the order of dialects, an
 * empty key), so a model that is exported and imported back would read as
 * changed.
 *
 * A property counts as said the same when the stored model, exported and read
 * back, gives the same value. The source of a table does when it is the same
 * table, letter case included. `document` has gone through `checkDocument` and,
 * with `sources`, `mapImportSources`.
 */
export function keepStoredWording(document: Obj, storedModel: unknown, sources: readonly SourceRef[]): Obj {
  if (!definitionOf(storedModel) || !definitionOf(document)) return document;
  const stored = checkOssieDocument(storedModel).document;
  let echo: Obj = checkDocument(importFromOssie03(exportToOssie03(storedModel, sources).document).document as Obj).checked.document;
  if (sources.length > 0) echo = mapImportSources(echo, { sources, stored }).document;

  const named = (list: unknown, name: unknown): Obj => (Array.isArray(list) ? list.find((e) => isObj(e) && e.name === name) : undefined) ?? {};
  const keep = (next: Obj, before: Obj, back: Obj, lists: readonly string[] = []): Obj => {
    const out: Obj = {};
    for (const key of new Set([...Object.keys(next), ...Object.keys(before)])) {
      let value = next[key];
      if (lists.includes(key)) {
        const inner = key === 'datasets' ? ['fields'] : [];
        if (Array.isArray(value)) value = value.map((e) => (isObj(e) ? keep(e, named(before[key], e.name), named(back[key], e.name), inner) : e));
      } else if (key === 'source' && sameTableSource(next, before, sources)) {
        value = before.source;
      } else if ((key !== 'source' || !sameTableSource(next, next, sources)) && stableJson(value) === stableJson(back[key]) && 'name' in before) {
        value = before[key];
      }
      if (value !== undefined) out[key] = value;
    }
    return out;
  };
  const { semantic_model: _model, ...root } = stored;
  const kept: Obj = {
    ...root,
    ...document,
    semantic_model: [keep(definitionOf(document)!, definitionOf(stored)!, definitionOf(echo)!, ['datasets', 'relationships', 'metrics'])],
  };
  // Never what the 0.1.1 schema refuses: a model stored before it was checked can hold that
  return checkOssieDocument(kept).schema.valid ? kept : document;
}
