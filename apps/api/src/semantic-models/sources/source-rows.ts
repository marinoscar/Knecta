/**
 * The sources of a semantic model (`semantic_model_sources`, #638). Only the
 * files of this folder read or write that table.
 */
import { ConflictException } from '@nestjs/common';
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

/** The sources of a model that is about to be read from, first source first; 409 `MODEL_SOURCE_MISSING` when it has none. */
export function sourcesToRead(model: { sources: readonly ModelSourceRow[] | undefined }): ModelSource[] {
  return requireSources(toModelSources(model.sources));
}

export function requireSources(sources: ModelSource[]): ModelSource[] {
  if (sources.length === 0) {
    throw new ConflictException({ code: 'MODEL_SOURCE_MISSING', message: 'The semantic model has no connection to read from' });
  }
  return sources;
}

/** The models that read a connection, through a source or the legacy pair. */
export function modelsOnConnection(connectionId: string): Prisma.SemanticModelWhereInput {
  return { OR: [{ connectionId }, { sources: { some: { connectionId } } }] };
}

type Reader = Pick<Prisma.TransactionClient, 'dataConnection'>;

/** A source with the key its datasets name. */
export interface KeyedSource extends SourcePair {
  key: string;
}

/**
 * The `sources` of a `semanticModel.create`: the model and its sources are one
 * write. Position 0 is the first source, which the caller also stores in the
 * legacy columns. The keys are given: the document already names them.
 */
export function modelSourcesOf(sources: readonly KeyedSource[]): Prisma.SemanticModelSourceCreateNestedManyWithoutSemanticModelInput {
  return {
    create: sources.map(({ connectionId, databaseName, key }, position) => ({
      connection: { connect: { id: connectionId } },
      databaseName: databaseName || null,
      key,
      position,
    })),
  };
}

/** `modelSourcesOf` for a model whose document names no source: the keys are made here, unique within the model. */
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
  return modelSourcesOf(
    pairs.map(({ connectionId, databaseName }) => {
      const name = names.get(connectionId);
      if (name === undefined) throw new Error(`Connection ${connectionId} no longer exists`);
      const key = sourceKeyFor(name, databaseName || null, taken);
      taken.add(key);
      return { connectionId, databaseName, key };
    }),
  );
}

/** The sources of a model, first source first. */
export async function readModelSources(
  db: Pick<Prisma.TransactionClient, 'semanticModelSource'>,
  semanticModelId: string,
): Promise<ModelSource[]> {
  return toModelSources(await db.semanticModelSource.findMany({ where: { semanticModelId }, ...MODEL_SOURCES_INCLUDE }));
}

/** Adds sources to a model, after those it has. The caller gives keys the model does not use yet. */
export async function addModelSources(tx: Prisma.TransactionClient, semanticModelId: string, sources: readonly KeyedSource[]): Promise<void> {
  if (sources.length === 0) return;
  const last = await tx.semanticModelSource.findFirst({ where: { semanticModelId }, orderBy: { position: 'desc' }, select: { position: true } });
  const next = (last?.position ?? -1) + 1;
  await tx.semanticModelSource.createMany({
    data: sources.map(({ connectionId, databaseName, key }, i) => ({
      semanticModelId,
      connectionId,
      databaseName: databaseName || null,
      key,
      position: next + i,
    })),
  });
}

/** Takes every source from a model whose sources are written again in the same transaction. */
export async function clearModelSources(tx: Prisma.TransactionClient, semanticModelId: string): Promise<void> {
  await tx.semanticModelSource.deleteMany({ where: { semanticModelId } });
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
