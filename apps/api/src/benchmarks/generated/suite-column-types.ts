/**
 * Reference column types of a suite (SMQ.10, #318): the `CREATE TABLE`
 * column types of the pack's `schema.sql`, for the datatype accuracy of
 * "semantic model against gold" when the gold model records no types.
 * Null when the pack has no schema file or it cannot be read: the datatype
 * score is then `inconclusive`, never a pass.
 */
import type { BenchmarkPackManifest } from '../suites/suite.types';
import { readPackFile } from '../suites/suite-registry';
import { parseSchemaColumnTypes, type ColumnTypeMap } from './semantic-model-score';

export function suiteSchemaTypes(manifest: BenchmarkPackManifest): ColumnTypeMap | null {
  if (!manifest.files?.schema) return null;
  try {
    const types = parseSchemaColumnTypes(readPackFile(manifest, 'schema').text);
    return types.size > 0 ? types : null;
  } catch {
    return null;
  }
}
