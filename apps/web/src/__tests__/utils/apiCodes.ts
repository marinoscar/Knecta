/**
 * The codes of the Excel work, read from the API's own source, so that a code
 * added there without a sentence here fails a test.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API = resolve(__dirname, '../../../../api/src');
const source = (file: string): string => readFileSync(resolve(API, file), 'utf8');

/** The literals between the two marks: a union type, or a `const` list. */
function literals(file: string, from: string, to: string): string[] {
  const text = source(file);
  const start = text.indexOf(from);
  const end = text.indexOf(to, start + from.length);
  const found = start < 0 || end < 0 ? [] : [...text.slice(start + from.length, end).matchAll(/'([A-Za-z_]+)'/g)].map((m) => m[1]);
  if (found.length === 0) throw new Error(`No codes found after "${from}" in ${file}`);
  return found;
}

/** `code: 'X'` wherever these files give one. */
const given = (...files: string[]): string[] => files.flatMap((f) => [...source(f).matchAll(/\bcode: '([A-Z_]+)'/g)].map((m) => m[1]));

const unique = (codes: string[]): string[] => [...new Set(codes)];

/** Codes of a failed job or step. */
export const apiJobCodes = (): string[] =>
  unique([...literals('excel-jobs/excel-job.ts', 'const CODES = [', '] as const'), 'internal', 'interrupted']);

/** Codes of the refusals of the routes of a subject. */
export function apiRefusalCodes(subject: 'semantic_model' | 'ontology'): string[] {
  const own =
    subject === 'ontology'
      ? given('ontologies/business/excel/ontology-excel.service.ts', 'ontologies/business/excel/ontology-excel-import.service.ts')
      : given(
          'semantic-models/excel/semantic-model-excel.service.ts',
          'semantic-models/excel/semantic-model-excel-import.service.ts',
          'semantic-models/excel/semantic-model-excel-new-model.service.ts',
        );
  // The warnings and problems of a row are given the same way, and are not refusals
  const rows = new Set(apiRowProblemCodes());
  return unique([...own, ...given('excel-jobs/excel-jobs.service.ts')]).filter((c) => !rows.has(c));
}

export const apiModelRowCodes = (): string[] =>
  unique([
    ...literals('semantic-models/excel/model-overlay.ts', 'export type ModelRowProblemCode =', ';'),
    // Given outside the union: by the new-model check, the import check and the checks of the document
    'SOURCE_SEVERAL_DATABASES',
    'FROM_ANOTHER_MODEL',
    'SCHEMA_INVALID',
    'MODEL_INVALID',
    ...literals('semantic-models/interchange/semantic-model-interchange.service.ts', 'export const ALREADY_IN_MODEL =', ';'),
  ]);

export const apiOntologyRowCodes = (): string[] =>
  unique([...literals('ontologies/business/excel/ontology-overlay.ts', 'export type OntologyRowProblemCode =', ';'), 'FROM_ANOTHER_MODEL']);

export const apiRowProblemCodes = (): string[] => unique([...apiModelRowCodes(), ...apiOntologyRowCodes()]);
