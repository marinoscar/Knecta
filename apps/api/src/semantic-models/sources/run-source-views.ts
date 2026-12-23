/**
 * The sources of a run as the API shows them (#646, design record section
 * 8.7a): names only, never a host or a credential. Whoever may read semantic
 * models may see them, as in the `sources` of a model.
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
  /** Null, like `dbType`, when the connection no longer exists. */
  connectionName: string | null;
  dbType: string | null;
}

/** The sources of each run, in the order of its tables: one query for the connections and one for the models, however many runs. */
export async function describeRunSources(
  db: Pick<Prisma.TransactionClient, 'dataConnection' | 'semanticModelSource'>,
  runs: readonly (StoredRun & { semanticModelId: string | null })[],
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
  return runs.map((run, i) => {
    const own = modelSources.filter((s) => s.semanticModelId === run.semanticModelId);
    return pairs[i].map((pair) => {
      const connection = connectionById.get(pair.connectionId);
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
