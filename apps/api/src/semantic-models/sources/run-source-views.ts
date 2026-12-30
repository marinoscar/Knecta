/**
 * The sources of a run as the API shows them (#646, design record section
 * 8.7a): names only, never a host or a credential. Whoever reads the run sees
 * the connections of its model, as in the `sources` of the model, and those of
 * a run without a model. A connection the model does not have (a run that
 * should have added it) is named to those who may use it (ACC.5, #1379).
 */
import { Prisma } from '@prisma/client';
import { StoredRun, sourcesOfRun } from './run-selection';
import { sourceOfPair } from './run-sources';
import { SourcePair } from './source-rows';

export interface RunSourceView extends SourcePair {
  /**
   * The key of the source of the run's model that reads this; null while the
   * run has no model, or when the model has no such source (yet). Two databases
   * read through a source that covers its whole connection share its key.
   */
  key: string | null;
  /** Null, like `dbType`, when the connection no longer exists, or is not one of the model and the person may not use it. */
  connectionName: string | null;
  dbType: string | null;
}

/**
 * The sources of each run, in the order of its tables: one query for the
 * connections and one for the models, however many runs. `usable` answers which
 * of these connections the person may use; asked once, and only when needed.
 */
export async function describeRunSources(
  db: Pick<Prisma.TransactionClient, 'dataConnection' | 'semanticModelSource'>,
  runs: readonly (StoredRun & { semanticModelId: string | null })[],
  usable: (connections: { connectionId: string }[]) => Promise<{ connectionId: string }[]>,
): Promise<RunSourceView[][]> {
  const pairs = runs.map(sourcesOfRun);
  const connectionIds = [...new Set(pairs.flat().map((p) => p.connectionId))];
  const modelIds = [...new Set(runs.flatMap((r) => r.semanticModelId ?? []))];
  const [connections, modelSources] = await Promise.all([
    connectionIds.length > 0
      ? db.dataConnection.findMany({ where: { id: { in: connectionIds } }, select: { id: true, name: true, dbType: true } })
      : [],
    modelIds.length > 0
      ? db.semanticModelSource.findMany({
          where: { semanticModelId: { in: modelIds } },
          select: { semanticModelId: true, key: true, connectionId: true, databaseName: true },
        })
      : [],
  ]);
  const connectionById = new Map(connections.map((c) => [c.id, c]));
  const sourcesOf = (run: { semanticModelId: string | null }) => modelSources.filter((s) => s.semanticModelId === run.semanticModelId);
  const isForeign = (run: { semanticModelId: string | null }, { connectionId }: SourcePair) =>
    run.semanticModelId !== null && !sourcesOf(run).some((s) => s.connectionId === connectionId);
  const foreign = [...new Set(runs.flatMap((run, i) => pairs[i].filter((pair) => isForeign(run, pair)).map((p) => p.connectionId)))];
  const named = new Set(foreign.length > 0 ? (await usable(foreign.map((connectionId) => ({ connectionId })))).map((c) => c.connectionId) : []);
  return runs.map((run, i) => {
    const own = sourcesOf(run);
    return pairs[i].map((pair) => {
      const connection = isForeign(run, pair) && !named.has(pair.connectionId) ? undefined : connectionById.get(pair.connectionId);
      return {
        key: sourceOfPair(pair, own)?.key ?? null,
        connectionId: pair.connectionId,
        connectionName: connection?.name ?? null,
        dbType: connection?.dbType ?? null,
        databaseName: pair.databaseName,
      };
    });
  });
}
