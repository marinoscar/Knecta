/**
 * Records the versions of a semantic model (CH.3, #1164;
 * docs/specs/CHANGE-HISTORY.md, "How a version is recorded"). Every write of
 * a model's document, element rows or generation context goes through
 * `withModelHistory` or `recordModelCreated`, inside its own transaction: the
 * version is stored with the write or not at all, and a transaction that is
 * tried again records once. `test/architecture/change-history.spec.ts` lists
 * the writers.
 *
 * It reads the whole model before and after the write, so the transaction
 * needs the limits of a bulk write (`BULK_TRANSACTION_OPTIONS`).
 */
import { NotFoundException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import { itemNotFound } from '../access/access-items';
import { isSemanticModelDeleting, lockModelUnlessDeleting } from '../semantic-models/deletion/model-deletion-guard';
import { runBulkTransaction } from '../semantic-models/elements/element-batch';
import type { ElementProposal } from '../semantic-models/elements/element-document';
import { createFirstRows } from '../semantic-models/elements/element-sync';
import { factsOf } from '../semantic-models/context/context-file-facts';
import { kindOf } from '../semantic-models/context/context-part-kind';
import { insertVersion, latestVersion, lineagesFor, putBlobs } from './change-store';
import { emptyState, type ChangeMeta, type HistoryState } from './change-types';
import { fullCopyEvery } from './history-settings';
import { MODEL_CONTEXT_SELECT, MODEL_ELEMENT_SELECT, modelEntriesOf, modelStateOf } from './model-state';
import { stateHash } from './rebuild';

type Tx = Prisma.TransactionClient;

/** The document of a model, and what it keeps of its rejected elements. */
export interface ModelContent {
  document: unknown;
  rejected: ElementProposal[];
}

/**
 * Judges what a write changed, inside its transaction (`semantic-models/access/`).
 * Asked before the write; what it answers sees the model before and after it,
 * and throws to refuse: nothing is stored then.
 */
export type ModelWriteGuard = (tx: Tx, semanticModelId: string) => Promise<(before: ModelContent, after: ModelContent) => Promise<void>>;

/**
 * Why a write is not judged by the connections of the person who made it
 * (ACC.5, #1379). `test/architecture/semantic-model-access.spec.ts` lists who
 * says so.
 * - `review`: accepts, rejects or deletes elements the model has;
 * - `context`: changes the generation context, which is a text;
 * - `at_start`: a job whose person was checked when it started;
 * - `system`: work that no person's request asked for.
 */
export type UnguardedWrite = 'review' | 'context' | 'at_start' | 'system';

export interface ModelChangeMeta extends ChangeMeta {
  /** Whose connections count for this write. */
  guard: ModelWriteGuard | UnguardedWrite;
}

interface ModelNow extends ModelContent {
  version: number;
  state: HistoryState;
  /** The texts of the context parts that `state` names by their hash. */
  texts: string[];
}

/** The model as this transaction sees it. `previous` gives the elements their lineages. */
async function readModel(tx: Tx, semanticModelId: string, previous: HistoryState | null, returning?: ChangeMeta['lineages']): Promise<ModelNow> {
  const model = await tx.semanticModel.findUnique({ where: { id: semanticModelId }, select: { model: true, modelVersion: true } });
  if (!model) throw itemNotFound('semantic_model', semanticModelId);
  const rows = await tx.semanticModelElement.findMany({ where: { semanticModelId }, select: MODEL_ELEMENT_SELECT });
  // A file that waits to be saved has no `semanticModelId`, and is not in the context yet
  const stored = await tx.semanticModelContextPart.findMany({ where: { semanticModelId }, select: MODEL_CONTEXT_SELECT, orderBy: { position: 'asc' } });
  const parts = stored.map((p) => ({ id: p.id, kind: kindOf(p), title: p.title, text: p.text, file: factsOf(p) }));
  const lineageOf = await lineagesFor(tx, { semanticModelId }, previous, modelEntriesOf(model.model, rows, parts), returning);
  return {
    document: model.model,
    rejected: rows.flatMap((row) => (!row.inModel && row.proposal ? [row.proposal as unknown as ElementProposal] : [])),
    version: model.modelVersion,
    state: modelStateOf(model.model, rows, parts, lineageOf),
    texts: parts.map((p) => p.text),
  };
}

async function record(tx: Tx, semanticModelId: string, now: ModelNow, before: HistoryState | null, meta: ChangeMeta): Promise<void> {
  await putBlobs(tx, semanticModelId, now.texts);
  await insertVersion(tx, { semanticModelId }, { version: now.version, meta, before, after: now.state, fullCopyEvery: await fullCopyEvery() });
}

/**
 * The model before a write, under its lock. A model without history gets its
 * missing element rows (a model older than those rows) and a `baseline` first.
 */
async function startOf(tx: Tx, semanticModelId: string): Promise<ModelNow> {
  const previous = await latestVersion(tx, { semanticModelId });
  if (previous) return readModel(tx, semanticModelId, previous.state);
  await createFirstRows(tx, semanticModelId);
  const now = await readModel(tx, semanticModelId, null);
  await record(tx, semanticModelId, now, null, { action: 'baseline', actorUserId: null });
  return now;
}

/**
 * Runs `write`, the statements that change the model, and stores what they
 * changed as one version. First in its transaction: it takes the lock of the
 * model (404, 409 `SEMANTIC_MODEL_DELETING`). A write that throws stores no
 * version. A write that changes the state without raising `modelVersion` is a
 * programming error and throws; one that changes neither stores nothing.
 * `guard` sees the model before and after, and refuses by throwing.
 */
export async function withModelHistory<T>(tx: Tx, semanticModelId: string, { guard, ...meta }: ModelChangeMeta, write: () => Promise<T>): Promise<T> {
  await lockModelUnlessDeleting(tx, semanticModelId);
  const before = await startOf(tx, semanticModelId);
  const judge = typeof guard === 'function' ? await guard(tx, semanticModelId) : null;
  const result = await write();
  const after = await readModel(tx, semanticModelId, before.state, meta.lineages);
  if (after.version === before.version) {
    if (stateHash(after.state) === stateHash(before.state)) return result;
    throw new Error(`Change history: semantic model ${semanticModelId} was changed without raising its version`);
  }
  await judge?.(before, after);
  await record(tx, semanticModelId, after, before.state, meta);
  return result;
}

/**
 * The model as it is now, with the lineages of its last version, for a restore
 * of the whole model (CH.7, #1168). What a write outside the history changed
 * is in it, as it is in the state that `withModelHistory` starts from.
 */
export async function readModelState(prisma: PrismaClient, semanticModelId: string): Promise<{ version: number; state: HistoryState }> {
  const last = await latestVersion(prisma, { semanticModelId });
  return readModel(prisma, semanticModelId, last?.state ?? null);
}

/** Stores the first version of a model created in this transaction, after its element rows and context parts. */
export async function recordModelCreated(tx: Tx, semanticModelId: string, meta: ChangeMeta): Promise<void> {
  const none = emptyState();
  await record(tx, semanticModelId, await readModel(tx, semanticModelId, none), none, meta);
}

/**
 * Gives a model without history its `baseline`, for a reader that needs one.
 * Does nothing for a model that has history, is gone or is being deleted.
 */
export async function ensureModelHistory(tx: Tx, semanticModelId: string): Promise<void> {
  if (await tx.changeVersion.findFirst({ where: { semanticModelId }, select: { id: true } })) return;
  try {
    await lockModelUnlessDeleting(tx, semanticModelId);
  } catch (error) {
    if (error instanceof NotFoundException || isSemanticModelDeleting(error)) return;
    throw error;
  }
  // Another transaction can have recorded one while this one waited for the lock
  if (await tx.changeVersion.findFirst({ where: { semanticModelId }, select: { id: true } })) return;
  await startOf(tx, semanticModelId);
}

/** The same outside a transaction, for a request that reads the history of one model. */
export async function openModelHistory(prisma: PrismaClient, semanticModelId: string): Promise<void> {
  await runBulkTransaction(prisma, (tx) => ensureModelHistory(tx, semanticModelId));
}
