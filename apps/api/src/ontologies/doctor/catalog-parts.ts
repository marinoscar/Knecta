/**
 * What the Doctor reads the catalog of (#648): one part per source of the
 * model, and per database of a source that covers several. Each is one read of
 * `CatalogReader`, and a dataset is looked up in its own part only: "not
 * there" says nothing in another. Pure.
 */
import { definitionOf } from '../../semantic-models/elements/element-document';
import { isCrossSourceQueryDataset } from '../../semantic-models/sources/dataset-relation';
import { datasetTable } from '../../semantic-models/sources/dataset-source';
import type { TableReference } from '../../semantic-models/sources/run-selection';
import { connectionOfDataset, sourceOfPair, type RunSource } from '../../semantic-models/sources/run-sources';
import type { CatalogModel, CatalogResult } from './catalog-reader.service';

export interface CatalogPart {
  /**
   * Tells the parts apart in subjects: the source key, with the database when
   * the source has several parts. Null for a model with one source and one
   * database, whose findings name no source.
   */
  scope: string | null;
  sourceKey: string;
  connectionId: string;
  databaseName: string;
  dbType: string;
  /** Names of its datasets. */
  datasets: string[];
  /** Every other dataset of the model. */
  notRead: ReadonlySet<string>;
}

export interface CatalogParts {
  parts: CatalogPart[];
  /** Datasets for which the model does not tell the source: they are in no part. */
  unresolved: string[];
}

export interface ReadPart extends CatalogPart {
  catalog: CatalogResult;
}

/** The live catalog of a model, source by source. */
export interface DoctorCatalog {
  parts: ReadPart[];
  unresolved: string[];
}

const lc = (s: string) => s.trim().toLowerCase();

const datasetsOf = (doc: unknown): { name: string; source?: unknown }[] => {
  const datasets: unknown = definitionOf(doc)?.datasets;
  return (Array.isArray(datasets) ? datasets : []).filter((d) => typeof d?.name === 'string');
};

export function catalogPartsOf(doc: unknown, sources: readonly RunSource[]): CatalogParts {
  const datasets = datasetsOf(doc);
  const names = datasets.map((d) => d.name);
  if (sources.length === 1) {
    const [{ key, connectionId, databaseName, dbType }] = sources;
    // A source without a database covers every one of its connection: the datasets say which
    const databases = new Map(datasets.map((d) => connectionOfDataset(d, sources)?.database ?? '').filter(Boolean).map((name) => [lc(name), name]));
    if (databaseName !== null || databases.size <= 1) {
      const database = databaseName ?? [...databases.values()][0] ?? '';
      return {
        parts: [{ scope: null, sourceKey: key, connectionId, databaseName: database, dbType: dbType ?? '', datasets: names, notRead: new Set() }],
        unresolved: [],
      };
    }
  }

  const found = new Map<string, Omit<CatalogPart, 'scope' | 'notRead'>>();
  const unresolved: string[] = [];
  // One without a table last: it is counted with the source, and needs no read of its own
  const hasTable = (d: { source?: unknown }) => datasetTable(d, sources) !== null;
  for (const d of [...datasets.filter(hasTable), ...datasets.filter((x) => !hasTable(x))]) {
    // #676: a query over several sources is of none of them, by its own statement: no part reads it, and
    // nothing about it is unresolved. The query dataset reader checks its tables on each source.
    if (isCrossSourceQueryDataset(d, sources)) continue;
    const at = connectionOfDataset(d, sources);
    if (!at) {
      unresolved.push(d.name);
      continue;
    }
    const known = hasTable(d) ? undefined : [...found.values()].find((p) => p.sourceKey === at.sourceKey);
    if (known) {
      known.datasets.push(d.name);
      continue;
    }
    const key = JSON.stringify([at.sourceKey, lc(at.database)]);
    const part = found.get(key);
    if (part) part.datasets.push(d.name);
    else {
      const dbType = sources.find((s) => s.key === at.sourceKey)?.dbType ?? '';
      found.set(key, { sourceKey: at.sourceKey, connectionId: at.connectionId, databaseName: at.database, dbType, datasets: [d.name] });
    }
  }
  const parts = [...found.values()];
  return {
    parts: parts.map((part) => ({
      ...part,
      scope: parts.filter((p) => p.sourceKey === part.sourceKey).length > 1 ? `${part.sourceKey}/${part.databaseName}` : part.sourceKey,
      notRead: new Set(names.filter((name) => !part.datasets.includes(name))),
    })),
    unresolved,
  };
}

/** What `CatalogReader` takes to read one part. */
export function catalogModelOf(model: { id: string; model: unknown }, part: CatalogPart, sources: readonly RunSource[]): CatalogModel {
  const { connectionId, databaseName, notRead, scope } = part;
  const target = { id: model.id, connectionId, databaseName, model: model.model };
  if (scope === null) return target;
  const isIn = (t: TableReference) =>
    sourceOfPair({ connectionId: t.connectionId, databaseName: t.database }, sources)?.key === part.sourceKey &&
    (scope === part.sourceKey || lc(t.database) === lc(databaseName));
  return { ...target, notRead, isIn };
}

/** The part a dataset is in; undefined when its source cannot be told. */
export const partOfDataset = (catalog: Pick<DoctorCatalog, 'parts'>, dataset: string): ReadPart | undefined =>
  catalog.parts.find((p) => p.scope === null || p.datasets.includes(dataset));

/** The keys of the sources that a join of these datasets connects; none when one statement reads them all. */
export function joinedSources(catalog: Pick<DoctorCatalog, 'parts'>, datasets: readonly string[]): string[] {
  const parts = new Set(datasets.map((d) => partOfDataset(catalog, d)));
  return parts.size > 1 && !parts.has(undefined) ? [...new Set([...parts].map((p) => p!.sourceKey))] : [];
}

/** Tables that datasets of several parts write the same way: their name alone does not tell them apart. */
export function sharedTableNames(doc: unknown, { parts }: Pick<CatalogParts, 'parts'>): Set<string> {
  const scopes = new Map<string, Set<string>>();
  for (const d of datasetsOf(doc)) {
    if (typeof d.source !== 'string') continue;
    const scope = parts.find((p) => p.datasets.includes(d.name))?.scope ?? '';
    scopes.set(lc(d.source), (scopes.get(lc(d.source)) ?? new Set()).add(scope));
  }
  return new Set([...scopes].filter(([, s]) => s.size > 1).map(([source]) => source));
}
