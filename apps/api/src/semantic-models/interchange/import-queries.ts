/**
 * The query datasets of an imported document (#673,
 * docs/research/datasets-from-a-query.md sections 14.5 and 21, point 79).
 *
 * A dataset whose `source` is a query is taken only as a write through the
 * authoring routes takes one: the query passes the rules of a dataset query
 * (`analyzeDatasetQuery`: one read-only statement over tables of one source of
 * the model), the dataset has a primary key, and datasets from a query are
 * switched on. Pure: nothing here connects, and an import never runs a query.
 * The tables a query reads are looked up in the catalog by the caller, by
 * listing only.
 *
 * Problems name the dataset, a code and a rule: never the query text.
 */
import { definitionOf } from '../elements/element-document';
import { type DatasetQueryRead, analyzeDatasetQuery } from '../sources/dataset-query';
import { datasetQueryDialect } from '../sources/dataset-relation';
import { type SourceRef, isQueryDataset, parseDatasetSource } from '../sources/dataset-source';
import type { LocatedProblem } from './import-document';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A source of the model with its engine. */
export interface ImportQuerySource extends SourceRef {
  dbType: string | null;
}

export interface ImportQueryOptions {
  sources: readonly ImportQuerySource[];
  /** `semanticModel.queryDatasets.enabled`. */
  enabled: boolean;
  /** `semanticModel.queryDatasets.maxQueryLength`. */
  maxQueryLength: number;
  /** The stored model: a query dataset it already holds, unchanged, needs no switch. */
  stored?: unknown;
}

/** A query dataset of the document that passed the rules, with the tables it reads. */
export interface ImportedQuery {
  dataset: string;
  pointer: string;
  /** The source the query reads; the first of them for a query over several (each read names its own). */
  source: ImportQuerySource;
  reads: DatasetQueryRead[];
}

export const IMPORT_QUERY_CODES = {
  disabled: 'QUERY_DATASETS_DISABLED',
  notReadOnly: 'QUERY_NOT_READ_ONLY',
  tableNotFound: 'QUERY_TABLE_NOT_FOUND',
  tooLong: 'QUERY_TOO_LONG',
  primaryKey: 'PRIMARY_KEY_REQUIRED',
  sourceRequired: 'SOURCE_REQUIRED',
  engine: 'SOURCE_NOT_DISCOVERABLE',
} as const;

const datasetsOf = (doc: unknown): Obj[] => {
  const datasets = definitionOf(doc)?.datasets;
  return Array.isArray(datasets) ? datasets : [];
};

/** The query datasets of a document, by the rules of `isQueryDataset`. */
export function hasQueryDatasets(doc: unknown, sources: readonly SourceRef[] = []): boolean {
  return datasetsOf(doc).some((d) => isQueryDataset(d, sources));
}

/**
 * Checks every query dataset of the document. `problems` block the import, on
 * a dry run as on an applied one; `queries` are those that passed.
 */
export function checkImportQueries(doc: unknown, options: ImportQueryOptions): { problems: LocatedProblem[]; queries: ImportedQuery[] } {
  const problems: LocatedProblem[] = [];
  const queries: ImportedQuery[] = [];
  const all = datasetsOf(doc);
  const storedSources = (query: boolean) =>
    new Map(datasetsOf(options.stored).filter((d) => isObj(d) && typeof d.source === 'string' && isQueryDataset(d, options.sources) === query).map((d) => [d.name, d.source]));
  // What the model already holds stays importable as it is
  const stored = storedSources(true);
  const storedText = storedSources(false);

  all.forEach((dataset, i) => {
    if (!isObj(dataset) || typeof dataset.name !== 'string') return;
    if (!isQueryDataset(dataset, options.sources)) {
      // Neither a table nor a query, yet a statement by its shape (`DELETE FROM ...`): nothing would ever run it, and it is refused all the same
      const text = typeof dataset.source === 'string' ? dataset.source.trim() : '';
      // A name has no space outside its quotes
      const unquoted = text.replace(/"[^"]*"|`[^`]*`|\[[^\]]*\]/g, '');
      if (!/\s/.test(unquoted) || storedText.get(dataset.name) === dataset.source) return;
      const dialect = datasetQueryDialect(options.sources[0]?.dbType) ?? 'postgresql';
      const rule = analyzeDatasetQuery(text, dialect, { maxQueryLength: options.maxQueryLength, sources: options.sources }).problems[0]?.code ?? 'not_a_query';
      problems.push({
        source: 'knecta',
        severity: 'error',
        code: IMPORT_QUERY_CODES.notReadOnly,
        pointer: `/semantic_model/0/datasets/${i}/source`,
        message: `Dataset "${dataset.name}": its source is neither a table nor a read-only query (${rule})`,
        element: { kind: 'dataset', key: dataset.name },
        rule,
      });
      return;
    }
    const name: string = dataset.name;
    const at = `/semantic_model/0/datasets/${i}`;
    const problem = (code: string, message: string, pointer = `${at}/source`, rule?: string) =>
      problems.push({
        source: 'knecta',
        severity: 'error',
        code,
        pointer,
        message: `Dataset "${name}": ${message}`,
        element: { kind: 'dataset', key: name },
        ...(rule ? { rule } : {}),
      });

    // Switched off: no route creates or changes one; a stored one stays as it is
    if (!options.enabled && stored.get(name) !== dataset.source) {
      problem(IMPORT_QUERY_CODES.disabled, 'its source is a query, and datasets from a query are switched off');
      return;
    }
    if (!Array.isArray(dataset.primary_key) || dataset.primary_key.filter((c: unknown) => typeof c === 'string' && c.trim() !== '').length === 0) {
      problem(IMPORT_QUERY_CODES.primaryKey, 'a dataset whose source is a query needs a primary key', `${at}/primary_key`);
    }

    const parsed = parseDatasetSource(dataset, options.sources);
    if (parsed.kind !== 'query') return;
    // #676: a query over several sources is DuckDB SQL with the source in front of each table. Checked in code, never run
    const cross = parsed.sourceKeys.length > 1;
    const named = parsed.sourceKeys.map((key) => options.sources.find((s) => s.key === key));
    const source = named[0];
    if (!source || named.some((s) => !s)) {
      problem(IMPORT_QUERY_CODES.sourceRequired, cross ? 'its query names a source the model does not have' : 'its query does not say which source of the model it reads');
      return;
    }
    const dialect = cross ? 'duckdb' : datasetQueryDialect(source.dbType);
    if (!dialect || named.some((s) => !datasetQueryDialect(s!.dbType))) {
      problem(IMPORT_QUERY_CODES.engine, 'no dataset query runs on the connection of its source');
      return;
    }
    const analysis = analyzeDatasetQuery(parsed.sql, dialect, {
      maxQueryLength: options.maxQueryLength,
      sources: options.sources,
      sourceKeys: parsed.sourceKeys,
      datasets: all,
      ...(cross ? { crossSource: true } : {}),
    });
    if (!analysis.ok) {
      for (const rule of new Set(analysis.problems.map((p) => p.code))) {
        if (rule.endsWith('_too_long')) problem(IMPORT_QUERY_CODES.tooLong, `its query is longer than ${options.maxQueryLength} characters`, undefined, rule);
        else if (rule === 'unknown_table')
          problem(
            IMPORT_QUERY_CODES.tableNotFound,
            cross
              ? 'its query reads a table that is not written as a table of a source it names (source.schema.table)'
              : 'its query reads a table that is in no source of the model',
            undefined,
            rule,
          );
        else problem(IMPORT_QUERY_CODES.notReadOnly, `its query does not pass the read-only rules (${rule})`, undefined, rule);
      }
      return;
    }
    queries.push({ dataset: name, pointer: `${at}/source`, source, reads: analysis.reads });
  });
  return { problems, queries };
}

/**
 * The query datasets of a document that a write changes (S5): `checkImportQueries`
 * for the datasets that are new, or whose `source`, sources or primary key
 * differ from the stored dataset of the same name. A dataset the model already
 * holds, sent back as it is stored, is not judged again: the write does not
 * touch it. Pure, like the check of an import.
 */
export function checkChangedQueries(doc: unknown, options: ImportQueryOptions): { problems: LocatedProblem[]; queries: ImportedQuery[] } {
  const identity = (d: Obj): string => {
    const parsed = parseDatasetSource(d, options.sources);
    return JSON.stringify([d.source ?? null, parsed.kind, parsed.kind === 'query' ? parsed.sourceKeys : null, Array.isArray(d.primary_key) ? d.primary_key : null]);
  };
  const stored = new Map(datasetsOf(options.stored).filter((d) => isObj(d) && typeof d.name === 'string').map((d) => [d.name as string, identity(d)]));
  const changed = new Set(datasetsOf(doc).filter((d) => isObj(d) && typeof d.name === 'string' && stored.get(d.name) !== identity(d)).map((d) => d.name as string));
  if (changed.size === 0) return { problems: [], queries: [] };
  const all = checkImportQueries(doc, options);
  return {
    problems: all.problems.filter((p) => !p.element || changed.has(p.element.key)),
    queries: all.queries.filter((q) => changed.has(q.dataset)),
  };
}
