import { ConflictException } from '@nestjs/common';
import { RunStatus } from '@prisma/client';
import { isForeignKeyViolation } from '../common/utils/foreign-key-violation';
import { runEvidenceDeletes } from '../semantic-models/evidence/evidence-rows';
import type { PersonActor } from '../access/access-actor';
import type { AccessService } from '../access/access.service';
import type { PrismaService } from '../prisma/prisma.service';
import { modelsOnConnection } from '../semantic-models/sources/source-rows';
import { selectionNames } from '../semantic-models/sources/run-selection';

/** A run in one of these states still reads the warehouse, or is about to. */
const LIVE_RUN_STATUSES: RunStatus[] = [RunStatus.pending, RunStatus.planning, RunStatus.executing];

/** What keeps a connection from being deleted. */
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

/** Who reads the 409. Left out only for work of an administrator, who may see every model. */
export interface UseReader {
  person: PersonActor;
  access: AccessService;
}

/**
 * The 409 `CONNECTION_IN_USE`. `details`: the models the reader may use, the
 * number of the others (`hidden`), and the live runs without a model.
 */
export async function connectionInUse(use: ConnectionUse, reader?: UseReader): Promise<ConflictException> {
  const seen = reader && (await reader.access.levelsOf(reader.person, 'semantic_model', use.semanticModels.map((model) => model.id)));
  const semanticModels = seen ? use.semanticModels.filter((model) => seen.has(model.id)) : use.semanticModels;
  const hidden = use.semanticModels.length - semanticModels.length;
  const models = use.semanticModels.length;
  const message =
    models > 0
      ? `The connection is used by ${models} semantic model${models === 1 ? '' : 's'}. Delete ${models === 1 ? 'it' : 'them'} first.${hidden > 0 ? ` You have no access to ${hidden} of them: ask an administrator.` : ''}`
      : use.activeRuns > 0
        ? 'A semantic model is being generated on this connection. Wait for the run to end, or cancel it.'
        : 'The connection is in use. Try again.';
  return new ConflictException({ code: 'CONNECTION_IN_USE', message, details: { semanticModels, hidden, activeRuns: use.activeRuns } });
}

/** 409 `CONNECTION_IN_USE` while a model (other than `ignoreModelIds`) or a live run uses the connection. */
export async function assertConnectionNotInUse(
  prisma: PrismaService,
  connectionId: string,
  ignoreModelIds: string[] = [],
  reader?: UseReader,
): Promise<void> {
  const use = await findConnectionUse(prisma, connectionId, ignoreModelIds);
  if (use.semanticModels.length > 0 || use.activeRuns > 0) throw await connectionInUse(use, reader);
}

/**
 * The one way to delete a connection: refused with 409 `CONNECTION_IN_USE`
 * while something uses it, else deleted with the ended runs on it that no model
 * names any more (deleting a model leaves its runs). All or nothing; a model or
 * run created in between is caught by the foreign keys and answers the same 409.
 * An ended run that names it only further down its `selection` stays, and is
 * still readable: the selection is a record of what was asked.
 */
export async function removeConnection(prisma: PrismaService, connectionId: string, reader?: UseReader): Promise<void> {
  await assertConnectionNotInUse(prisma, connectionId, [], reader);
  const endedRuns = { connectionId, semanticModelId: null, status: { notIn: LIVE_RUN_STATUSES } };
  try {
    await prisma.$transaction([
      ...runEvidenceDeletes(prisma, endedRuns),
      prisma.semanticModelRun.deleteMany({ where: endedRuns }),
      prisma.dataConnection.delete({ where: { id: connectionId } }),
    ]);
  } catch (error) {
    if (isForeignKeyViolation(error)) throw await connectionInUse(await findConnectionUse(prisma, connectionId), reader);
    throw error;
  }
}
