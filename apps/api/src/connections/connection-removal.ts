import { ConflictException } from '@nestjs/common';
import { Prisma, RunStatus } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { modelsOnConnection } from '../semantic-models/sources/source-rows';
import { selectionNames } from '../semantic-models/sources/run-selection';

/** A run in one of these states still reads the warehouse, or is about to. */
const LIVE_RUN_STATUSES: RunStatus[] = [RunStatus.pending, RunStatus.planning, RunStatus.executing];

/** What keeps a connection from being deleted; `details` of the 409 `CONNECTION_IN_USE`. */
export interface ConnectionUse {
  semanticModels: { id: string; name: string }[];
  /** Live runs that no semantic model names (a first generation). */
  activeRuns: number;
}

/**
 * The semantic models on a connection (through any of their sources, or with a
 * run on it), and its live runs without a model. A live run counts for every
 * connection its `selection` names, not only the first. `ignoreModelIds` are
 * models the caller deletes first; their live runs count, because a run
 * outlives its model.
 */
export async function findConnectionUse(
  prisma: PrismaService,
  connectionId: string,
  ignoreModelIds: string[] = [],
): Promise<ConnectionUse> {
  const [semanticModels, activeRuns] = await Promise.all([
    prisma.semanticModel.findMany({
      where: {
        id: { notIn: ignoreModelIds },
        OR: [
          modelsOnConnection(connectionId),
          { runs: { some: { connectionId } } },
          { runs: { some: { ...selectionNames(connectionId), status: { in: LIVE_RUN_STATUSES } } } },
        ],
      },
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.semanticModelRun.count({
      where: {
        status: { in: LIVE_RUN_STATUSES },
        AND: [
          { OR: [{ connectionId }, selectionNames(connectionId)] },
          { OR: [{ semanticModelId: null }, { semanticModelId: { in: ignoreModelIds } }] },
        ],
      },
    }),
  ]);
  return { semanticModels, activeRuns };
}

export function connectionInUse(use: ConnectionUse): ConflictException {
  const models = use.semanticModels.length;
  const message =
    models > 0
      ? `The connection is used by ${models} semantic model${models === 1 ? '' : 's'}. Delete ${models === 1 ? 'it' : 'them'} first.`
      : use.activeRuns > 0
        ? 'A semantic model is being generated on this connection. Wait for the run to end, or cancel it.'
        : 'The connection is in use. Try again.';
  return new ConflictException({ code: 'CONNECTION_IN_USE', message, details: use });
}

/** 409 `CONNECTION_IN_USE` while a model (other than `ignoreModelIds`) or a live run uses the connection. */
export async function assertConnectionNotInUse(
  prisma: PrismaService,
  connectionId: string,
  ignoreModelIds: string[] = [],
): Promise<void> {
  const use = await findConnectionUse(prisma, connectionId, ignoreModelIds);
  if (use.semanticModels.length > 0 || use.activeRuns > 0) throw connectionInUse(use);
}

/** P2003; PostgreSQL 18 reports a RESTRICT violation as 23001, which Prisma has no code for. */
function isForeignKeyViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2003';
  return error instanceof Prisma.PrismaClientUnknownRequestError && /\b23001\b/.test(error.message);
}

/**
 * The one way to delete a connection: refused with 409 `CONNECTION_IN_USE`
 * while something uses it, else deleted with the ended runs on it that no model
 * names any more (deleting a model leaves its runs). All or nothing; a model or
 * run created in between is caught by the foreign keys and answers the same 409.
 * An ended run that names it only further down its `selection` stays, and is
 * still readable: the selection is a record of what was asked.
 */
export async function removeConnection(prisma: PrismaService, connectionId: string): Promise<void> {
  await assertConnectionNotInUse(prisma, connectionId);
  try {
    await prisma.$transaction([
      prisma.semanticModelRun.deleteMany({
        where: { connectionId, semanticModelId: null, status: { notIn: LIVE_RUN_STATUSES } },
      }),
      prisma.dataConnection.delete({ where: { id: connectionId } }),
    ]);
  } catch (error) {
    if (isForeignKeyViolation(error)) throw connectionInUse(await findConnectionUse(prisma, connectionId));
    throw error;
  }
}
