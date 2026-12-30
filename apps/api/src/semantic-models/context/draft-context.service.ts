import { HttpException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { JobProgressView } from '../../common/jobs/job-steps';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { runBulkTransaction } from '../elements/element-batch';
import { factsOf, MAX_CONTEXT_FILES } from './context-file-facts';
import { LAST_JOB, LOST, toProgress } from './context-file-job';
import { contextLimits } from './context-limits';
import { contextFileLimit, contextUsers, fileCount, PART_SELECT, replaceContextParts, resolveContextParts, type StoredPart } from './context-part-rows';
import { withKind } from './context-part-kind';
import { joinContextParts, type ContextPartWrite } from './context-parts';
import { ContextSectionsService } from './sections/context-sections.service';
import { contextPartView, type ContextPartView, type GenerationContextView } from './generation-context.service';

/** `GET`/`PUT /api/semantic-models/drafts/:id/context`: that of a model, without a version. */
export interface DraftContextView extends Omit<GenerationContextView, 'modelVersion' | 'semanticModelId' | 'parts'> {
  /** There is no model yet. */
  semanticModelId: null;
  draftId: string;
  /** `progress`: of a file while it is known, 24 hours after its reading at most. */
  parts: (ContextPartView & { progress: JobProgressView | null })[];
}

const DRAFT_NOT_FOUND = 'DRAFT_NOT_FOUND';
/** Also for the draft of another person. */
export const draftNotFound = () => new NotFoundException({ code: DRAFT_NOT_FOUND, message: 'Draft not found' });
export const isDraftNotFound = (error: unknown): boolean =>
  error instanceof HttpException && (error.getResponse() as { code?: unknown } | null)?.code === DRAFT_NOT_FOUND;

/**
 * First in every transaction that changes a draft or its context: the row stays
 * locked until the commit, so a file that has been read and a run that starts
 * wait for each other. Returns the time of the last change; 404 when the draft is
 * gone or another person's.
 */
export async function lockDraft(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, id: string, userId: string): Promise<Date> {
  const [row] = await tx.$queryRaw<{ updatedAt: Date }[]>`
    SELECT updated_at AS "updatedAt" FROM semantic_model_drafts WHERE id = ${id}::uuid AND owner_id = ${userId}::uuid FOR UPDATE`;
  if (!row) throw draftNotFound();
  return row.updatedAt;
}

/** The time of a change, always after the one before it: a run that starts tells a changed draft by it. */
export const changedAfter = (last: Date) => new Date(Math.max(Date.now(), last.getTime() + 1));

/** The file is read, or waits for it. */
export const isBeingRead = (part: Pick<StoredPart, 'fileName' | 'readStatus'> & { fileJobs: { status: string }[] }) =>
  part.fileName !== null && part.readStatus === null && part.fileJobs[0]?.status === 'running';
/** The reading ended without a word about the file. */
export const isLost = (part: Pick<StoredPart, 'fileName' | 'readStatus'> & { fileJobs: { status: string }[] }) =>
  part.fileName !== null && part.readStatus === null && !isBeingRead(part);

/**
 * The context of a draft of the wizard (SCE.6, #1340): the parts of a model that
 * does not exist yet. The last write wins, and each moves the time of the last
 * change. The text is never logged or audited.
 */
@Injectable()
export class DraftContextService {
  private readonly sections: ContextSectionsService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly settings?: SystemSettingsService,
    @Optional() sections?: ContextSectionsService,
  ) {
    this.sections = sections ?? new ContextSectionsService(prisma);
  }

  async get(draftId: string, userId: string): Promise<DraftContextView> {
    const draft = await this.prisma.semanticModelDraft.findFirst({
      where: { id: draftId, ownerId: userId },
      select: { updatedAt: true, contextParts: { select: { ...PART_SELECT, fileJobs: LAST_JOB }, orderBy: { position: 'asc' } } },
    });
    if (!draft) throw draftNotFound();
    const parts = draft.contextParts.map(withKind);
    const [user, limits, sections] = await Promise.all([
      contextUsers(this.prisma, [userId, ...parts.map((p) => p.addedById)]),
      contextLimits(this.settings),
      this.sections.countsOf(parts.map((p) => p.id)),
    ]);
    const context = joinContextParts(parts);
    const owner = parts.length > 0 ? user(userId) : null;
    return {
      semanticModelId: null,
      draftId,
      context,
      parts: parts.map((part) => ({
        ...contextPartView(part, user, sections),
        ...(isLost(part) ? LOST : {}),
        progress: part.fileJobs[0] ? toProgress(part.fileJobs[0]) : null,
      })),
      length: context?.length ?? 0,
      createdBy: owner,
      updatedBy: owner,
      updatedAt: owner && draft.updatedAt,
      limits,
    };
  }

  /**
   * The whole list. A file that is still read and that the list does not name
   * stays at the end: it can have arrived after the list was read, and only its
   * removal takes it away.
   */
  async put(draftId: string, parts: readonly ContextPartWrite[], userId: string): Promise<DraftContextView> {
    await this.locked(draftId, userId, async (tx) => {
      const current = (
        await tx.semanticModelContextPart.findMany({
          where: { draftId },
          select: { ...PART_SELECT, fileJobs: LAST_JOB },
          orderBy: { position: 'asc' },
        })
      ).map(withKind);
      const named = new Set(parts.map((p) => p.id));
      const next = [
        ...resolveContextParts(current, parts),
        ...current
          .filter((p) => isBeingRead(p) && !named.has(p.id))
          .map((stored) => ({ stored, kind: stored.kind, title: stored.title, text: stored.text, file: factsOf(stored) })),
      ];
      if (fileCount(next) > Math.max(MAX_CONTEXT_FILES, fileCount(current))) throw contextFileLimit();
      await replaceContextParts(tx, { draftId }, current, next, { userId, now: new Date() });
      await this.sections.splitPending(tx, { draftId });
    });
    return this.get(draftId, userId);
  }

  /** One transaction on a draft of this person, which is changed by it. */
  locked<T>(draftId: string, userId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return runBulkTransaction(this.prisma, async (tx) => {
      const last = await lockDraft(tx, draftId, userId);
      const result = await work(tx);
      await tx.semanticModelDraft.update({ where: { id: draftId }, data: { updatedAt: changedAfter(last) }, select: { id: true } });
      return result;
    });
  }

  /** The end of the list. */
  async nextPosition(tx: Prisma.TransactionClient, draftId: string): Promise<number> {
    const { _max } = await tx.semanticModelContextPart.aggregate({ where: { draftId }, _max: { position: true } });
    return (_max.position ?? -1) + 1;
  }

  async assertOwn(draftId: string, userId: string): Promise<void> {
    if (!(await this.prisma.semanticModelDraft.findFirst({ where: { id: draftId, ownerId: userId }, select: { id: true } }))) throw draftNotFound();
  }
}
