import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { AccessService } from '../../access/access.service';
import { JobRunner } from '../../common/jobs/job-runner';
import { ago } from '../../common/jobs/job-timing';
import { PrismaService } from '../../prisma/prisma.service';
import { assertRunAccess } from '../access/run-access';
import { runBulkTransaction } from '../elements/element-batch';
import { CONTEXT_FILE_JOB, LAST_JOB, LOST } from '../context/context-file-job';
import { toKindColumns, withKind } from '../context/context-part-kind';
import { contextFileReading, PART_SELECT } from '../context/context-part-rows';
import { changedAfter, draftNotFound, isBeingRead, isLost, lockDraft } from '../context/draft-context.service';
import { NO_FILE, RUN_CONTEXT_SELECT, RunContextService, toSource, type RunContextSource } from '../context/run-context.service';
import { ContextSectionsService } from '../context/sections/context-sections.service';
import type { CreateModelDraftBody, ModelDraftFields } from '../dto/model-draft.dto';
import { plannedDescription } from '../sources/generation-plan';
import { assertSelectionSize, normalizeDraftSelection, normalizeSelection, selectionOfRun, type DraftTable, type TableReference } from '../sources/run-selection';
import { ProcessTurns } from '../../common/utils/process-turns';

/** Drafts one person can have. */
export const MAX_DRAFTS = 10;
/** A draft is deleted this long after its last change. */
export const DRAFT_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

const DRAFT_SELECT = {
  id: true,
  name: true,
  description: true,
  step: true,
  connectionIds: true,
  selection: true,
  queryHistory: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.SemanticModelDraftSelect;
type DraftRow = Prisma.SemanticModelDraftGetPayload<{ select: typeof DRAFT_SELECT }>;

const asJson = (selection: DraftTable[]) => selection as unknown as Prisma.InputJsonValue;
const tablesOf = (row: Pick<DraftRow, 'selection'>) => row.selection as unknown as DraftTable[];

/** Whether a run reads the query history, by connection id. */
export type HistoryChoice = Record<string, boolean>;
const choiceOf = (row: { queryHistory: Prisma.JsonValue }) => (row.queryHistory ?? {}) as HistoryChoice;

/** `GET /api/semantic-models/drafts/:id`. */
export interface ModelDraftView extends Omit<DraftRow, 'selection' | 'queryHistory'> {
  selection: DraftTable[];
  /** Chosen connections that are left out, here, in `selection` and in `queryHistory`: deleted, or taken from the person. */
  unavailableConnections: number;
  queryHistory: HistoryChoice;
  /** When it is deleted unless it is changed before. */
  expiresAt: Date;
}

/** `GET /api/semantic-models/drafts`. */
export interface ModelDraftSummary extends Omit<ModelDraftView, 'selection' | 'queryHistory'> {
  tables: number;
  contextParts: number;
  /** Of the context parts, those that are files. */
  files: number;
}

const expiresAt = ({ updatedAt }: Pick<DraftRow, 'updatedAt'>) => new Date(updatedAt.getTime() + DRAFT_KEPT_MS);

/** A stored draft without the connections its owner does not reach any more, nor their tables (#1378). */
function reachableOf(row: Pick<DraftRow, 'connectionIds' | 'selection' | 'queryHistory'>, reachable: ReadonlyMap<string, unknown>) {
  const connectionIds = row.connectionIds.filter((id) => reachable.has(id));
  return {
    connectionIds,
    selection: tablesOf(row).filter((table) => reachable.has(table.connectionId)),
    queryHistory: Object.fromEntries(Object.entries(choiceOf(row)).filter(([id]) => reachable.has(id))) as HistoryChoice,
    unavailableConnections: row.connectionIds.length - connectionIds.length,
  };
}

/** The draft was changed between the checks of a run and its start: the run is checked again. */
export class DraftChangedError extends Error {}

/** What a run takes from a draft. */
export interface DraftForRun {
  name: string;
  description: string;
  selection: TableReference[];
  queryHistory: HistoryChoice;
  parts: RunContextSource[];
  /** In the transaction that creates the run: its parts become those of the run and the draft is gone. */
  handOver: (tx: Prisma.TransactionClient, runId: string) => Promise<void>;
}

/**
 * The drafts of the wizard for a new semantic model (SCE.6, #1340): a person's
 * own, seen by nobody else. The last write wins, and each moves the time after
 * which the draft is deleted. The tables are checked against their connections
 * only when a run starts. A connection the person lost stays stored and is only
 * counted in what they read; a run from such a draft is refused as from an
 * unknown connection. Logs hold ids and counts only: a name, a description
 * and a text are content. Not audited: nothing that others see changes.
 */
@Injectable()
export class ModelDraftsService {
  private readonly logger = new Logger(ModelDraftsService.name);
  /**
   * One creation of a person at a time, and two in all, in this process: a
   * transaction that waits for the person's lock holds a connection of the
   * pool, and with the pool full the one that has the lock cannot go on.
   */
  private readonly creating = new ProcessTurns(2);
  private readonly sections: ContextSectionsService;
  private readonly access: AccessService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly runContext: RunContextService,
    @Optional() private readonly jobs?: JobRunner,
    @Optional() sections?: ContextSectionsService,
    @Optional() access?: AccessService,
  ) {
    this.access = access ?? new AccessService(prisma);
    this.sections = sections ?? new ContextSectionsService(prisma);
  }

  async list(person: PersonActor): Promise<{ items: ModelDraftSummary[]; max: number }> {
    const rows = await this.prisma.semanticModelDraft.findMany({
      where: { ownerId: person.id },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: { ...DRAFT_SELECT, contextParts: { select: { kind: true } } },
    });
    const reachable = await this.access.levelsOf(person, 'connection', [...new Set(rows.flatMap((row) => row.connectionIds))]);
    return {
      items: rows.map(({ contextParts, ...row }) => {
        const { selection, connectionIds, unavailableConnections } = reachableOf(row, reachable);
        const { selection: _stored, queryHistory: _choice, ...fields } = row;
        return {
          ...fields,
          connectionIds,
          unavailableConnections,
          expiresAt: expiresAt(row),
          tables: selection.length,
          contextParts: contextParts.length,
          files: contextParts.filter(({ kind }) => kind !== 'text').length,
        };
      }),
      max: MAX_DRAFTS,
    };
  }

  async get(id: string, person: PersonActor): Promise<ModelDraftView> {
    const row = await this.prisma.semanticModelDraft.findFirst({ where: { id, ownerId: person.id }, select: DRAFT_SELECT });
    if (!row) throw draftNotFound();
    return this.viewOf(row, person);
  }

  async create({ fromRunId, ...sent }: CreateModelDraftBody, person: PersonActor): Promise<ModelDraftView> {
    const { id: userId } = person;
    const copied = fromRunId ? await this.copyOfRun(fromRunId, person) : null;
    if (copied && !sent.selection) copied.fields.selection = await this.tablesToKeep(copied.fields.selection ?? [], sent.connectionIds, person);
    const { name = '', description = '', step = 'name', connectionIds = [], selection = [], queryHistory } = checked({ ...copied?.fields, ...given(sent) });
    const row = await this.creating.run(userId, () => runBulkTransaction(this.prisma, async (tx) => {
      // The second of two requests at the same time counts the draft of the first
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`semantic_model_drafts:${userId}`}::text, 0))`;
      const own = await tx.semanticModelDraft.findMany({ where: { ownerId: userId }, orderBy: { updatedAt: 'asc' }, select: { id: true, name: true, updatedAt: true } });
      if (own.length >= MAX_DRAFTS) {
        throw new ConflictException({
          code: 'DRAFT_LIMIT',
          message: `You have ${MAX_DRAFTS} drafts, the most one person can have; delete one first`,
          details: { maxDrafts: MAX_DRAFTS, oldest: own[0] },
        });
      }
      const created = await tx.semanticModelDraft.create({
        data: { ownerId: userId, name, description, step, connectionIds, selection: asJson(selection), queryHistory },
        select: DRAFT_SELECT,
      });
      if (copied && copied.parts.length > 0) {
        await tx.semanticModelContextPart.createMany({
          data: copied.parts.map(({ id: _id, kind, pageStarts, ...part }, position) => ({
            ...part,
            ...toKindColumns(kind),
            // `null` alone would not empty a JSON column
            ...(pageStarts === null ? {} : { pageStarts }),
            draftId: created.id,
            position,
            addedById: userId,
          })),
        });
        await this.sections.splitPending(tx, { draftId: created.id });
      }
      return created;
    }));
    this.logger.log(`Semantic model draft ${row.id} created by user ${userId}${fromRunId ? ` from run ${fromRunId}` : ''}`);
    return this.viewOf(row, person);
  }

  async update(id: string, changes: ModelDraftFields, person: PersonActor): Promise<ModelDraftView> {
    const { id: userId } = person;
    const row = await this.prisma.$transaction(async (tx) => {
      const last = await lockDraft(tx, id, userId);
      const stored = await tx.semanticModelDraft.findUniqueOrThrow({ where: { id }, select: DRAFT_SELECT });
      const kept = changes.selection ? [] : await this.tablesToKeep(tablesOf(stored), changes.connectionIds, person, tx);
      const sent = given(changes);
      if (sent.queryHistory) sent.queryHistory = { ...(await this.hiddenChoices(stored, person, tx)), ...sent.queryHistory };
      const { selection, ...rest } = checked({ connectionIds: stored.connectionIds, selection: kept, queryHistory: choiceOf(stored), ...sent });
      return tx.semanticModelDraft.update({ where: { id }, data: { ...rest, selection: asJson(selection), updatedAt: changedAfter(last) }, select: DRAFT_SELECT });
    });
    return this.viewOf(row, person);
  }

  private async viewOf(row: DraftRow, person: PersonActor): Promise<ModelDraftView> {
    const reachable = await this.access.levelsOf(person, 'connection', row.connectionIds);
    return { ...row, ...reachableOf(row, reachable), expiresAt: expiresAt(row) };
  }

  /**
   * What the draft says about the query history of connections the person does
   * not reach. They do not see it, so what they send lacks it: it stays, and a
   * history they left out stays left out when they get the connection back.
   */
  private async hiddenChoices(stored: DraftRow, person: PersonActor, tx: Prisma.TransactionClient): Promise<HistoryChoice> {
    const choices = Object.entries(choiceOf(stored));
    const reachable = await this.access.describe(person, 'connection', choices.map(([id]) => id), tx);
    return Object.fromEntries(choices.filter(([id]) => !reachable.has(id)));
  }

  /**
   * The tables a draft has, when `connectionIds` replaces its connections: those
   * of a left-out connection the person does not reach go with it. They cannot
   * see such tables, so `CONNECTION_NOT_CHOSEN` would name what is hidden.
   */
  private async tablesToKeep(tables: TableReference[], connectionIds: string[] | undefined, person: PersonActor, tx?: Prisma.TransactionClient): Promise<TableReference[]> {
    if (!connectionIds) return tables;
    const chosen = new Set(connectionIds.map((id) => id.toLowerCase()));
    const others = [...new Set(tables.map((table) => table.connectionId))].filter((id) => !chosen.has(id));
    const reachable = await this.access.describe(person, 'connection', others, tx);
    return tables.filter((table) => chosen.has(table.connectionId) || reachable.has(table.connectionId));
  }

  /** The draft with its context; a file that is being read is read no further. */
  async remove(id: string, userId: string): Promise<void> {
    const jobs = await runBulkTransaction(this.prisma, async (tx) => {
      await lockDraft(tx, id, userId);
      const running = await tx.semanticModelContextFileJob.findMany({ where: { draftId: id, status: 'running' }, select: { id: true } });
      await tx.semanticModelDraft.delete({ where: { id }, select: { id: true } });
      return running;
    });
    jobs.forEach((job) => this.jobs?.cancel(CONTEXT_FILE_JOB, job.id));
    this.logger.log(`Semantic model draft ${id} deleted by user ${userId}`);
  }

  /** Deletes the drafts nobody changed for 7 days; one with a file that is being read waits for its end, which is a change. */
  async purgeExpired(): Promise<void> {
    const { count } = await this.prisma.semanticModelDraft.deleteMany({
      where: { updatedAt: { lt: ago(DRAFT_KEPT_MS) }, fileJobs: { none: { status: 'running' } } },
    });
    if (count > 0) this.logger.log(`Deleted ${count} semantic model drafts nobody changed for 7 days`);
  }

  // ─── Start a run ──────────────────────────────────────────────────────────

  /**
   * What a run needs of the draft: 400 `DRAFT_INCOMPLETE` without a name or a
   * table, 409 `CONTEXT_FILE_READING` while a file is read. Nothing changes
   * before `handOver`, which throws `DraftChangedError` when the draft is not
   * the one that was read here.
   */
  async forRun(id: string, userId: string): Promise<DraftForRun> {
    const draft = await this.prisma.semanticModelDraft.findFirst({
      where: { id, ownerId: userId },
      select: { ...DRAFT_SELECT, contextParts: { select: { ...PART_SELECT, fileJobs: LAST_JOB }, orderBy: { position: 'asc' } } },
    });
    if (!draft) throw draftNotFound();
    const selection = tablesOf(draft);
    const missing = [...(draft.name.trim() === '' ? ['name'] : []), ...(selection.length === 0 ? ['selection'] : [])];
    if (missing.length > 0) {
      throw new BadRequestException({
        code: 'DRAFT_INCOMPLETE',
        message: `The draft has no ${missing.map((field) => (field === 'name' ? 'name' : 'tables')).join(' and no ')} yet`,
        details: { missing },
      });
    }
    if (draft.contextParts.some(isBeingRead)) throw contextFileReading('A file is still being read; start the run when it has been read');
    // Of the connections with a table: only those are checked for the person when the run starts
    const read = new Set(selection.map((table) => table.connectionId));
    const lost = draft.contextParts.filter(isLost).map((part) => part.id);
    return {
      name: draft.name,
      description: draft.description,
      // Without how each table was added
      selection: normalizeSelection(selection),
      queryHistory: Object.fromEntries(Object.entries(choiceOf(draft)).filter(([id]) => read.has(id))),
      parts: draft.contextParts.map((part) => toSource(withKind(part))),
      handOver: async (tx, runId) => {
        const last = await lockDraft(tx, id, userId);
        if (last.getTime() !== draft.updatedAt.getTime()) throw new DraftChangedError();
        if (lost.length > 0) {
          await tx.semanticModelContextPart.updateMany({ where: { id: { in: lost } }, data: { ...LOST, chars: 0 } });
        }
        await tx.semanticModelContextPart.updateMany({ where: { draftId: id }, data: { draftId: null, runId } });
        await tx.semanticModelDraft.delete({ where: { id }, select: { id: true } });
      },
    };
  }

  /** A run that made no model, as the fields and parts of a draft. */
  private async copyOfRun(runId: string, person: PersonActor) {
    const found = await this.prisma.semanticModelRun.findUnique({
      where: { id: runId },
      select: { ...RUN_CONTEXT_SELECT, createdByUserId: true, status: true, name: true, selection: true, connectionId: true, databaseName: true, selectedTables: true, queryHistory: true },
    });
    const run = await assertRunAccess(this.access, person, runId, found, 'use');
    if (!['failed', 'cancelled'].includes(run.status) || run.semanticModelId) {
      throw new ConflictException({ code: 'RUN_NOT_RETRYABLE', message: 'Only a failed or cancelled run that was to make a new model can be tried again' });
    }
    const selection = normalizeSelection(selectionOfRun(run));
    const fields: ModelDraftFields = {
      name: run.name ?? '',
      description: plannedDescription(run.plan) ?? '',
      step: 'generate',
      connectionIds: selection.map((table) => table.connectionId),
      selection,
      queryHistory: choiceOf(run),
    };
    // An older run recorded its parts, or only one text
    const parts = (await this.runContext.storedPartsOf(run)) ?? (await this.runContext.partsOf(run)).map((part) => ({ ...NO_FILE, ...part }));
    return { fields, parts };
  }
}

/** Without the fields that were not sent. */
const given = (fields: ModelDraftFields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as ModelDraftFields;

/** Each table and connection once, within the limits of a run, and no table of a connection that is not chosen. */
function checked<T extends ModelDraftFields>(fields: T): T & { selection: DraftTable[]; connectionIds: string[]; queryHistory: HistoryChoice } {
  const selection = normalizeDraftSelection(fields.selection ?? []);
  const connectionIds = [...new Set((fields.connectionIds ?? []).map((id) => id.toLowerCase()))];
  assertSelectionSize(selection, connectionIds);
  const chosen = new Set(connectionIds);
  const others = [...new Set(selection.map((table) => table.connectionId))].filter((id) => !chosen.has(id));
  if (others.length > 0) {
    throw new BadRequestException({
      code: 'CONNECTION_NOT_CHOSEN',
      message: 'The selection has tables of a connection that is not in connectionIds',
      details: { connectionIds: others },
    });
  }
  const queryHistory = Object.fromEntries(Object.entries(fields.queryHistory ?? {}).flatMap(([id, isRead]) => (chosen.has(id.toLowerCase()) ? [[id.toLowerCase(), isRead]] : [])));
  return { ...fields, selection, connectionIds, queryHistory };
}
