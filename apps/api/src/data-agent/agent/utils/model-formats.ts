/**
 * The number formats a semantic model states, for the result columns of one
 * answer (NF.4, #1488; docs/specs/NUMBER-FORMATS.md, "In the semantic model").
 * Built in memory from the stored document of the model: no query, nothing
 * kept. A column traced to a field takes the field's format (the rules for
 * aggregates then apply, `outputFormats`); a calculated column that has the
 * name of a metric takes the metric's. Pure: no I/O, no logging.
 */
import type { NumberFormat } from '../../../common/format/number-format';
import type { FormatOfColumn } from '../../../common/sql/output-formats';
import { datasetOfTable, datasetsIn, type DatasetTableRef } from '../../../common/sql/sql-analysis';
import { readNumberFormat } from '../../../semantic-models/agent/osi/number-format-value';
import { sourceColumnOf } from '../../../semantic-models/elements/source-columns';
import { isQueryDataset, sourceOfDataset, type SourceRef } from '../../../semantic-models/sources/dataset-source';

export interface ModelFormats {
  /** For the statements of one connection (`sourceKey`), or of the only one. */
  formatOfColumn(sourceKey?: string | null): FormatOfColumn;
  /** The format of the metric with this name, without case. */
  formatOfMetric(name: string): NumberFormat | null;
}

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const named = (list: unknown): Obj[] => (Array.isArray(list) ? list.filter((e): e is Obj => isObj(e) && typeof e.name === 'string' && e.name !== '') : []);
const lc = (s: string) => s.toLowerCase();

const written = (f: NumberFormat) => JSON.stringify([f.kind, f.decimals, f.currency, f.percentScale, f.unit]);

/** The format of the field that reads `column`: the one of that name first, else the first with a format. */
function formatOfField(dataset: Obj, isQuery: boolean, column: string): NumberFormat | null {
  const fields = named(dataset.fields);
  const key = lc(column);
  const reading = fields.filter((f) => lc(sourceColumnOf(f) ?? '') === key);
  // A field of a query dataset may describe a result column by its name alone
  const candidates = reading.length > 0 || !isQuery ? reading : fields.filter((f) => lc(f.name) === key);
  const own = candidates.find((f) => lc(f.name) === key);
  if (own) return readNumberFormat(own);
  return candidates.map(readNumberFormat).find((f) => f !== null) ?? null;
}

export function modelFormats(model: unknown, sources: readonly SourceRef[]): ModelFormats {
  const def: Obj = isObj(model) && Array.isArray(model.semantic_model) && isObj(model.semantic_model[0]) ? model.semantic_model[0] : {};
  const datasets = named(def.datasets);
  const refs: DatasetTableRef[] = datasets.map((d) => ({
    name: d.name,
    source: typeof d.source === 'string' ? d.source : '',
    sourceKey: sources.length > 1 ? (sourceOfDataset(d, sources)?.key ?? null) : null,
    ...(isQueryDataset(d, sources) ? { sourceKind: 'query' as const } : {}),
  }));

  // Two metrics of one name that disagree say nothing
  const metrics = new Map<string, NumberFormat | null>();
  for (const metric of [...named(def.metrics), ...datasets.flatMap((d) => named(d.metrics))]) {
    const format = readNumberFormat(metric);
    if (!format) continue;
    const key = lc(metric.name);
    const held = metrics.get(key);
    metrics.set(key, held === undefined || (held !== null && written(held) === written(format)) ? format : null);
  }

  return {
    formatOfColumn: (sourceKey) => (table, column) => {
      if (!table) return null;
      const dot = table.lastIndexOf('.');
      const name = datasetOfTable(
        { name: table.slice(dot + 1), schema: dot < 0 ? null : table.slice(0, dot) },
        datasetsIn(refs, sourceKey),
      );
      if (name === null) return null;
      // Two connections may hold a table of one name, under one dataset name each
      const index = refs.findIndex((r) => r.name === name && (!sourceKey || !r.sourceKey || r.sourceKey === sourceKey));
      return index < 0 ? null : formatOfField(datasets[index], refs[index].sourceKind === 'query', column);
    },
    formatOfMetric: (name) => metrics.get(lc(name)) ?? null,
  };
}
