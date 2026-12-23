/**
 * The sources of a semantic model (`semantic_model_sources`, #638). Only the
 * files of this folder read or write that table.
 */
import { Prisma } from '@prisma/client';
import { sourceKeyFor } from './source-key';

/** One connection and database that a model or a run reads. */
export interface SourcePair {
  connectionId: string;
  /** Null: whatever database the dataset's source names. */
  databaseName: string | null;
}

/** A source of a model as the API returns it. */
export interface ModelSource extends SourcePair {
  key: string;
  connectionName: string;
  dbType: string;
}

/** For the `include` of a `semanticModel` query whose rows go through `toModelSources`. */
export const MODEL_SOURCES_INCLUDE = {
  orderBy: { position: 'asc' },
  select: {
    key: true,
    connectionId: true,
    databaseName: true,
    connection: { select: { name: true, dbType: true } },
  },
} satisfies Prisma.SemanticModel$sourcesArgs;

export type ModelSourceRow = Prisma.SemanticModelSourceGetPayload<{ select: (typeof MODEL_SOURCES_INCLUDE)['select'] }>;

export function toModelSources(rows: readonly ModelSourceRow[] | undefined): ModelSource[] {
  return (rows ?? []).map((row) => ({
    key: row.key,
    connectionId: row.connectionId,
    connectionName: row.connection.name,
    dbType: row.connection.dbType,
    databaseName: row.databaseName,
  }));
}

/** The models that read a connection, through a source or the legacy pair. */
export function modelsOnConnection(connectionId: string): Prisma.SemanticModelWhereInput {
  return { OR: [{ connectionId }, { sources: { some: { connectionId } } }] };
}

type Reader = Pick<Prisma.TransactionClient, 'dataConnection'>;

/**
 * The `sources` of a `semanticModel.create`: the model and its sources are one
 * write. Keys are unique within the model; position 0 is the first pair, which
 * the caller also stores in the legacy columns.
 */
export async function newModelSources(
  db: Reader,
  pairs: readonly SourcePair[],
): Promise<Prisma.SemanticModelSourceCreateNestedManyWithoutSemanticModelInput> {
  const connections = await db.dataConnection.findMany({
    where: { id: { in: [...new Set(pairs.map((p) => p.connectionId))] } },
    select: { id: true, name: true },
  });
  const names = new Map(connections.map((c) => [c.id, c.name]));
  const taken = new Set<string>();
  return {
    create: pairs.map(({ connectionId, databaseName: database }, position) => {
      const name = names.get(connectionId);
      if (name === undefined) throw new Error(`Connection ${connectionId} no longer exists`);
      const databaseName = database || null;
      const key = sourceKeyFor(name, databaseName, taken);
      taken.add(key);
      return { connection: { connect: { id: connectionId } }, databaseName, key, position };
    }),
  };
}

/**
 * Point the first source of an existing single-source model at `pair`, for a
 * model whose legacy pair is written again (a benchmark suite reinstall). The
 * key stays: a document may name it. A model without a source gets one.
 */
export async function setFirstSource(tx: Prisma.TransactionClient, semanticModelId: string, pair: SourcePair): Promise<void> {
  const databaseName = pair.databaseName || null;
  const first = await tx.semanticModelSource.findFirst({ where: { semanticModelId }, orderBy: { position: 'asc' } });
  if (!first) {
    await tx.semanticModel.update({ where: { id: semanticModelId }, data: { sources: await newModelSources(tx, [pair]) } });
  } else if (first.connectionId !== pair.connectionId || first.databaseName !== databaseName) {
    await tx.semanticModelSource.update({ where: { id: first.id }, data: { connectionId: pair.connectionId, databaseName } });
  }
}
