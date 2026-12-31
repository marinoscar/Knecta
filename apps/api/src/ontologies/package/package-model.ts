/** The semantic model as a package holds it (`package-format.ts`). Pure. */
import { detachKnectaValues } from '../../semantic-models/agent/osi/knecta-extensions';
import { checkOssieDocument } from '../../semantic-models/agent/osi/ossie-document';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { parseDatasetSource } from '../../semantic-models/sources/dataset-source';
import type { ModelSource } from '../../semantic-models/sources/source-rows';
import type { PackageManifest } from './package-format';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

/** A field without the values that were read from its column. */
function withoutSampleValues(field: Obj): Obj {
  const out = detachKnectaValues(field, ['sample_data']).element;
  if (!isObj(out.ai_context) || !('sample_data' in out.ai_context)) return out;
  const { sample_data: _values, ...context } = out.ai_context;
  return { ...out, ai_context: context };
}

/**
 * The stored document in the Ossie 0.1.1 shape, as the model's export gives it,
 * without the sample values of its fields: a package holds no data value.
 */
export function packageModelDocument(stored: unknown): Obj {
  const { document } = checkOssieDocument(stored);
  for (const definition of list(document.semantic_model)) {
    for (const dataset of list(definition.datasets)) {
      if (Array.isArray(dataset.fields)) dataset.fields = dataset.fields.map((f) => (isObj(f) ? withoutSampleValues(f) : f));
    }
  }
  return document;
}

/** The datasets of the model, and how many read each of its sources. */
export function packageTables(
  document: unknown,
  sources: readonly ModelSource[],
): Pick<NonNullable<PackageManifest['semanticModel']>, 'tables' | 'sources'> {
  const datasets = list(definitionOf(document)?.datasets);
  const reads = datasets.map((dataset) => {
    const parsed = parseDatasetSource(dataset, sources);
    return parsed.kind === 'query' ? parsed.sourceKeys : parsed.kind === 'table' ? [parsed.sourceKey] : [];
  });
  return {
    tables: datasets.length,
    sources: sources.map(({ key, connectionName, dbType, databaseName }) => ({
      key,
      connectionName,
      dbType,
      databaseName,
      tables: reads.filter((keys) => keys.includes(key)).length,
    })),
  };
}
