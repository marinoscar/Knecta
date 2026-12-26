/**
 * Where the datasets of a document come from, for a new model (#958). A
 * document names its sources by `source_key` or by the database of a `source`;
 * a person says which connection and database each name is. `planSources` reads
 * that, without a guess: what has no answer is listed. `placeSources` then
 * makes the sources of the model and writes them into the document. Pure.
 */
import { definitionOf } from '../elements/element-document';
import {
  type SourceRef,
  databaseOfSource,
  isQueryDataset,
  moveSourceDatabase,
  setDatasetQuery,
  setSourceKey,
  statedSourceKey,
  statedSourceKeys,
} from '../sources/dataset-source';
import { sourceKeyFor, sourceKeySlug } from '../sources/source-key';
import type { ModelSource } from '../sources/source-rows';
import { datasetsOf } from './import-document';

type Obj = Record<string, any>;

export interface SourceTarget {
  connectionId: string;
  /** Null: the databases the document names. */
  database: string | null;
}

export interface SourceChoices {
  /** A database or source key of the document to where it is; letter case does not matter. */
  sourceMap?: Record<string, SourceTarget>;
  /** Where the datasets are that name neither. */
  defaultSource?: SourceTarget;
}

/** A name the document uses for a source. */
export interface SourceName {
  name: string;
  /** The databases that the tables under this name are in. */
  databases: string[];
  datasets: string[];
}

export interface SourcePlan {
  /** The databases of the choices, which tell an old name with a dot in it from a query. Every reading of one document uses the same. */
  refs: readonly SourceRef[];
  /** The distinct targets in use, in document order. */
  targets: SourceTarget[];
  /** Per dataset, in document order, its targets by index: one, or several for a query over several sources. */
  datasets: number[][];
  /** Per target, the first source key the document states for it. */
  statedKeys: (string | null)[];
  /** The datasets without a target. The plan can be used only when there are none. */
  unmapped: { dataset: string; source: string }[];
  /** The names that are not mapped, in document order. */
  names: SourceName[];
  /** The datasets that name no source and have no target. */
  unnamed: string[];
  /** The names that stand for several databases and were given one. */
  severalDatabases: { name: string; databases: string[] }[];
}

const lc = (s: string) => s.trim().toLowerCase();
const same = (a: SourceTarget, b: SourceTarget) => a.connectionId === b.connectionId && a.database === b.database;

/** The position of an equal item, added when there is none. */
function indexIn(targets: SourceTarget[], target: SourceTarget): number {
  const at = targets.findIndex((t) => same(t, target));
  return at >= 0 ? at : targets.push(target) - 1;
}

const normal = ({ connectionId, database }: SourceTarget): SourceTarget => ({ connectionId: connectionId.toLowerCase(), database: database || null });

/** Sources as `dataset-source.ts` reads them: the databases help it read an old name with a dot in it. */
const refsOf = (targets: readonly SourceTarget[]): SourceRef[] =>
  targets.map(({ connectionId, database }, i) => ({ key: String(i), connectionId, databaseName: database }));

/** `doc` is in the 0.1.1 shape and has passed `checkDocument`. */
export function planSources(doc: unknown, { sourceMap = {}, defaultSource }: SourceChoices): SourcePlan {
  const wanted = new Map(Object.entries(sourceMap).map(([name, target]) => [lc(name), normal(target)]));
  const choices: SourceTarget[] = [];
  for (const target of [...wanted.values(), ...(defaultSource ? [normal(defaultSource)] : [])]) indexIn(choices, target);
  const refs = refsOf(choices);
  const databases = refs.map((r) => r.databaseName);

  const names = new Map<string, SourceName>();
  const use = (name: string, dataset: string, database: string | null) => {
    const found = names.get(lc(name)) ?? { name, databases: [], datasets: [] };
    names.set(lc(name), found);
    if (!found.datasets.includes(dataset)) found.datasets.push(dataset);
    if (database !== null && !found.databases.some((d) => lc(d) === lc(database))) found.databases.push(database);
  };

  // What each dataset calls its source; a table that says both goes by its key, unless only its database is mapped
  const said = datasetsOf(doc).map((dataset) => {
    const query = isQueryDataset(dataset, refs);
    const stated = query ? statedSourceKeys(dataset) : [statedSourceKey(dataset)].filter((k): k is string => k !== null);
    if (query) {
      for (const key of stated) use(key, dataset.name, null);
      return { dataset, query, stated, by: stated };
    }
    const database = databaseOfSource(dataset.source, databases);
    const options = database === null ? stated : [...stated, database];
    const by = options.find((name) => wanted.has(lc(name))) ?? options[0];
    if (by !== undefined) use(by, dataset.name, database);
    return { dataset, query, stated, by: by === undefined ? [] : [by] };
  });

  // A dataset that names nothing goes to the only source, once it is known to be the only one
  const mapped: SourceTarget[] = [];
  for (const name of names.keys()) if (wanted.has(name)) indexIn(mapped, wanted.get(name)!);
  const open = [...names].filter(([name]) => !wanted.has(name)).map(([, name]) => name);
  const fallback = defaultSource ? normal(defaultSource) : open.length === 0 && mapped.length === 1 ? mapped[0] : undefined;

  const plan: SourcePlan = {
    refs,
    targets: [],
    datasets: [],
    statedKeys: [],
    unmapped: [],
    names: open,
    unnamed: [],
    severalDatabases: [...names]
      .filter(([name, { databases: found }]) => found.length > 1 && !!wanted.get(name)?.database)
      .map(([, { name, databases: found }]) => ({ name, databases: found })),
  };
  for (const { dataset, query, stated, by } of said) {
    const found = by.length > 0 ? by.map((name) => wanted.get(lc(name))) : [fallback];
    if (found.some((target) => !target)) {
      // Never the query text
      plan.unmapped.push({ dataset: dataset.name, source: query || typeof dataset.source !== 'string' ? '' : dataset.source });
      if (by.length === 0) plan.unnamed.push(dataset.name);
      plan.datasets.push([]);
      continue;
    }
    const at = found.map((target) => indexIn(plan.targets, target!));
    at.forEach((target, i) => (plan.statedKeys[target] ??= stated[i] ?? null));
    plan.datasets.push([...new Set(at)]);
  }
  return plan;
}

export interface PlacedSources {
  /** A copy in which each dataset names its source of the model, and a table its database. */
  document: Obj;
  sources: ModelSource[];
  mapping: { dataset: string; sourceKey: string }[];
  databasesChanged: { from: string; to: string; datasets: number }[];
}

/**
 * The document over the sources of the new model. A source keeps the key the
 * document gives it when that is one a model can have, so that a file comes
 * back as it was; else its key is made from the name of its connection.
 * `connections` holds each connection of the plan by id.
 */
export function placeSources(doc: Obj, plan: SourcePlan, connections: ReadonlyMap<string, { name: string; dbType: string }>): PlacedSources {
  const document: Obj = JSON.parse(JSON.stringify(doc));
  // The stated keys first: a key that is made must not take one of them
  const taken = new Set<string>();
  const kept = plan.targets.map((_, i) => {
    const key = plan.statedKeys[i];
    if (!key || sourceKeySlug(key) !== key || taken.has(key)) return null;
    taken.add(key);
    return key;
  });
  const sources = plan.targets.map(({ connectionId, database }, i): ModelSource => {
    const connection = connections.get(connectionId);
    if (!connection) throw new Error(`Connection ${connectionId} is not known`);
    const key = kept[i] ?? sourceKeyFor(connection.name, database, taken);
    taken.add(key);
    return { key, connectionId, connectionName: connection.name, dbType: connection.dbType, databaseName: database };
  });

  const mapping: PlacedSources['mapping'] = [];
  const databasesChanged: PlacedSources['databasesChanged'] = [];
  datasetsOf(document).forEach((dataset, i) => {
    const own = plan.datasets[i].map((at) => sources[at]);
    mapping.push({ dataset: dataset.name, sourceKey: own[0].key });
    if (isQueryDataset(dataset, plan.refs)) {
      setDatasetQuery(dataset, dataset.source, own.map((s) => s.key));
      return;
    }
    const to = own[0].databaseName;
    const from = moveSourceDatabase(dataset, to, plan.refs);
    if (from !== null && to !== null) {
      const change = databasesChanged.find((c) => lc(c.from) === lc(from) && c.to === to);
      if (change) change.datasets += 1;
      else databasesChanged.push({ from, to, datasets: 1 });
    }
    if (sources.length > 1 || statedSourceKey(dataset) !== null) setSourceKey(dataset, own[0].key);
  });
  return { document, sources, mapping, databasesChanged };
}

/** The name inside a document, offered as the name of the new model. */
export function suggestedNameOf(doc: unknown): string | null {
  const name = definitionOf(doc)?.name;
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : null;
}
