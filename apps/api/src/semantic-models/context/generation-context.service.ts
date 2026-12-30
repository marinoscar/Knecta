import { ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { itemNotFound } from '../../access/access-items';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { announceModelChange } from '../semantic-model-events';
import { runBulkTransaction } from '../elements/element-batch';
import type { PreparedWrite } from '../elements/prepared-write';
import { factsOf, fileView, MAX_CONTEXT_FILES, sameFile, toFileColumns, type ContextFileFacts, type ContextFileView } from './context-file-facts';
import { contextLimits, type ContextLimits } from './context-limits';
import {
  contextFileLimit,
  contextFileNotFound,
  contextFileReading,
  contextUsers,
  fileCount,
  joiningFiles,
  PART_SELECT,
  replaceContextParts,
  resolveContextParts,
  type ContextPartInput,
  type ContextUser,
  type NextPart,
  type StoredPart,
} from './context-part-rows';
import { withKind } from './context-part-kind';
import { ContextPartContent, countWords, joinContextParts, sameParts, textAsParts, type ContextPartKind, type ContextPartWrite } from './context-parts';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { ContextSectionsService, type SectionCounts } from './sections/context-sections.service';

export type { ContextPartInput, ContextUser } from './context-part-rows';

/** One part of a context as the response shows it. */
export interface ContextPartView extends ContextPartContent, ContextFileView {
  id: string;
  addedBy: ContextUser | null;
  addedAt: Date;
  /** Of a file; null for a typed text and for a file without text. */
  words: number | null;
  /** Pieces of its text (SCE.4, #1338); all 0 for a file that could not be read. */
  sections: SectionCounts;
}

/** What replaces a context: the list of parts, or one text. */
export type ContextInput = { parts?: (ContextPartInput | ContextPartWrite)[]; context?: string };

/** What the reading of a file gave: its text, empty when it could not be read. */
export interface ReadContextFile {
  text: string;
  file: ContextFileFacts;
}

/** `sections`: the counts of `ContextSectionsService.countsOf`. */
export function contextPartView(part: StoredPart, user: (id: string | null) => ContextUser | null, sections: ReadonlyMap<string, SectionCounts>): ContextPartView {
  const { id, kind, title, text, addedById, addedAt } = part;
  return {
    id, kind, title, text, addedBy: user(addedById), addedAt, ...fileView(part),
    words: kind === 'text' ? null : countWords(text),
    sections: sections.get(id) ?? { total: 0, general: 0, targeted: 0 },
  };
}

/** `GET`/`PUT /api/semantic-models/:id/context`. */
export interface GenerationContextView {
  semanticModelId: string;
  /** The joined text of the parts, as the AI reads it. */
  context: string | null;
  parts: ContextPartView[];
  length: number;
  createdBy: ContextUser | null;
  updatedBy: ContextUser | null;
  updatedAt: Date | null;
  modelVersion: number;
  limits: ContextLimits;
}

/** `GET /api/semantic-models/:id/context/sections/:sectionId`: one section of the saved context. */
export interface ContextSectionView {
  id: string;
  partId: string;
  title: string;
  fileName: string | null;
  kind: ContextPartKind;
  heading: string | null;
  /** Of a PDF. */
  pageFrom: number | null;
  pageTo: number | null;
  text: string;
}

/** Where a context write came from (audit meta). */
export type ContextWriteSource = 'context_route' | 'regeneration_run' | 'restore';

const CONTEXT_SELECT = {
  id: true,
  status: true,
  modelVersion: true,
  generationContext: true,
  generationContextCreatedById: true,
  generationContextUpdatedById: true,
  generationContextUpdatedAt: true,
  // Without the files that wait to be saved: those have no `semanticModelId` yet
  contextParts: { select: PART_SELECT, orderBy: { position: 'asc' } },
} as const;

type ContextRow = {
  id: string;
  status: string;
  modelVersion: number;
  generationContext: string | null;
  generationContextCreatedById: string | null;
  generationContextUpdatedById: string | null;
  generationContextUpdatedAt: Date | null;
  contextParts: StoredPart[];
};

const modelNotFound = (modelId: string) => new NotFoundException(`Semantic model with ID ${modelId} not found`);

/**
 * SMS.1 (#460), SMC.7 (#642): read and write the generation context of a
 * semantic model, an ordered list of parts without a length limit.
 * `generation_context` keeps the joined text for one release.
 * The text is never logged or audited; audit meta holds ids and lengths.
 *
 * A change of the context raises the model version, like every other write
 * to the model that is guarded by `If-Match`: the version is the model's one
 * concurrency token, so two people editing the context cannot overwrite each
 * other. Saving the same context again changes nothing and keeps the version.
 */
@Injectable()
export class GenerationContextService {
  private readonly logger = new Logger(GenerationContextService.name);

  private readonly sections: ContextSectionsService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly settings?: SystemSettingsService,
    @Optional() sections?: ContextSectionsService,
  ) {
    this.sections = sections ?? new ContextSectionsService(prisma);
  }

  async get(modelId: string): Promise<GenerationContextView> {
    const row = await this.load(modelId);
    return this.view(row);
  }

  /** 404 `CONTEXT_SECTION_NOT_FOUND` for one that is no longer in the saved context of this model. */
  async section(modelId: string, sectionId: string): Promise<ContextSectionView> {
    if ((await this.prisma.semanticModel.count({ where: { id: modelId } })) === 0) throw modelNotFound(modelId);
    const section = await this.sections.sectionOf(modelId, sectionId);
    if (!section) throw new NotFoundException({ code: 'CONTEXT_SECTION_NOT_FOUND', message: 'This text is no longer in the context of the model' });
    const { id, heading, pageFrom, pageTo, text, part } = section;
    return { id, partId: part.id, title: part.title, fileName: part.fileName, kind: part.kind, heading, pageFrom, pageTo, text };
  }

  /**
   * `PUT /api/semantic-models/:id/context`: replace the context (an empty
   * list or text clears it). `If-Match` is required: 428 when absent, 409 MODEL_VERSION_STALE.
   */
  async put(modelId: string, input: ContextInput, expectedVersion: number | undefined, userId: string): Promise<GenerationContextView & { changed: boolean }> {
    if (expectedVersion === undefined) {
      throw new HttpException(
        { code: 'PRECONDITION_REQUIRED', message: 'If-Match with the model version is required' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const row = await this.load(modelId);
    assertModelNotDeleting(row);
    if (row.modelVersion !== expectedVersion) this.stale(row.modelVersion);
    const changed = await this.write(row, input, userId, 'context_route', { expectedVersion });
    if (changed) announceModelChange(this.events, modelId, userId);
    const after = changed ? await this.load(modelId) : row;
    return { ...(await this.view(after)), changed };
  }

  /**
   * The parts as they are, and as `put` would store them (SCE.7, #1341), with
   * its errors for a list it refuses. `unchanged`: it would write nothing.
   */
  async preview(modelId: string, parts: ContextPartWrite[], userId: string): Promise<{ current: StoredPart[]; next: NextPart[]; unchanged: boolean }> {
    const row = await this.load(modelId);
    assertModelNotDeleting(row);
    const { staged, parts: next, same } = await this.nextOf(row, { parts }, userId);
    await this.assertRoom(this.prisma, row, next, staged);
    return { current: row.contextParts, next, unchanged: same };
  }

  /**
   * Save a context from a regeneration run (`saveContext: true`). The caller
   * has already checked an `If-Match` it was given; the write is still guarded
   * by the version it read. Returns the model version after the write.
   * It announces no model change: the run that follows does, once it has merged.
   */
  async saveFromRun(modelId: string, text: string, userId: string, runId?: string): Promise<number> {
    const row = await this.load(modelId);
    const changed = await this.write(row, { context: text }, userId, 'regeneration_run', { expectedVersion: row.modelVersion, runId });
    return changed ? row.modelVersion + 1 : row.modelVersion;
  }

  /**
   * CH.6 (#1167): the parts of an older version, written as a restore records
   * itself. A part that is still stored keeps who added it. False when the
   * context is that one already.
   */
  async restore(modelId: string, parts: ContextPartInput[], expectedVersion: number, userId: string, recorded: Pick<PreparedWrite, 'history' | 'audit'>): Promise<boolean> {
    const row = await this.load(modelId);
    assertModelNotDeleting(row);
    if (row.modelVersion !== expectedVersion) this.stale(row.modelVersion);
    const changed = await this.write(row, { parts }, userId, 'restore', { expectedVersion, recorded });
    if (changed) announceModelChange(this.events, modelId, userId);
    return changed;
  }

  /**
   * A file that was uploaded for the context itself joins its end once it is
   * read (SCE.3, #1337), also one that could not be read. `prove` runs in the
   * transaction. `removed`: the file is gone, and nothing changes. `no_room`:
   * the context was filled meanwhile; what was read is stored, and the file
   * waits for its person as one that was uploaded to be saved.
   */
  async addReadFile(modelId: string, partId: string, { text, file }: ReadContextFile, userId: string, prove: (tx: Prisma.TransactionClient) => Promise<void>): Promise<'added' | 'removed' | 'no_room'> {
    const outcome = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, modelId, { action: 'context_updated', actorUserId: userId, guard: 'context' }, async () => {
      await prove(tx);
      const parts = await this.savedParts(tx, modelId);
      const upload = { id: partId, stagedModelId: modelId };
      const found = await tx.semanticModelContextPart.findFirst({ where: upload, select: PART_SELECT });
      if (!found) return 'removed' as const;
      const waiting = withKind(found);
      // Under the lock of the model: of two files for the last place, one gets it
      const hasRoom = fileCount(parts) < MAX_CONTEXT_FILES;
      const position = (parts.at(-1)?.position ?? -1) + 1;
      const { count } = await tx.semanticModelContextPart.updateMany({
        where: upload,
        data: {
          text,
          ...toFileColumns(file),
          sectionsSplitterVersion: null,
          ...(hasRoom ? { semanticModelId: modelId, stagedModelId: null, stagedAt: null, position } : {}),
        },
      });
      if (count === 0) return 'removed' as const;
      if (!hasRoom) return 'no_room' as const;
      await this.storeJoined(tx, modelId, [...parts, { ...waiting, text }], userId, 'context_file_added', {
        fileId: partId,
        kind: waiting.kind,
        bytes: file.bytes,
        pages: file.pages,
        pagesWithoutText: file.pagesWithoutText,
        chars: file.chars,
        readStatus: file.readStatus,
        readCode: file.readCode,
      });
      return 'added' as const;
    }));
    if (outcome === 'added') announceModelChange(this.events, modelId, userId);
    return outcome;
  }

  /** Takes a file out of the context; false when none of its files has this id. */
  async removeFile(modelId: string, partId: string, userId: string): Promise<boolean> {
    const removed = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, modelId, { action: 'context_updated', actorUserId: userId, guard: 'context' }, async () => {
      const parts = await this.savedParts(tx, modelId);
      const part = parts.find((p) => p.id === partId && p.fileName !== null);
      if (!part) return false;
      await tx.semanticModelContextPart.deleteMany({ where: { id: partId } });
      await this.storeJoined(tx, modelId, parts.filter((p) => p !== part), userId, 'context_file_removed', { fileId: partId, kind: part.kind });
      return true;
    }));
    if (removed) announceModelChange(this.events, modelId, userId);
    return removed;
  }

  private async savedParts(tx: Prisma.TransactionClient, semanticModelId: string): Promise<StoredPart[]> {
    return (await tx.semanticModelContextPart.findMany({ where: { semanticModelId }, select: PART_SELECT, orderBy: { position: 'asc' } })).map(withKind);
  }

  /**
   * 409 `CONTEXT_FILE_LIMIT` for a list that brings files, more than there are
   * or uploaded ones, when they and the files that will join by themselves are
   * over the limit, whatever the list leaves out. Files that wait for their
   * person to save them take no place. Final only under the lock of the model.
   */
  private async assertRoom(
    client: Pick<Prisma.TransactionClient, 'semanticModelContextPart'>,
    row: ContextRow,
    parts: readonly NextPart[],
    staged: ReadonlyMap<string, StoredPart>,
  ): Promise<void> {
    const files = fileCount(parts);
    if (staged.size === 0 && files <= fileCount(row.contextParts)) return;
    const joining = await client.semanticModelContextPart.count({ where: { ...joiningFiles(row.id), id: { notIn: [...staged.keys()] } } });
    if (files + joining > MAX_CONTEXT_FILES) throw contextFileLimit();
  }

  /** The joined text of the parts after one was added or removed, with the version and the audit row: ids, codes and counts only. */
  private async storeJoined(
    tx: Prisma.TransactionClient,
    modelId: string,
    parts: readonly ContextPartContent[],
    userId: string,
    action: 'context_file_added' | 'context_file_removed',
    meta: Record<string, string | number | null>,
  ): Promise<void> {
    const next = joinContextParts(parts);
    const { generationContextCreatedById: author } = (await tx.semanticModel.findUnique({ where: { id: modelId }, select: { generationContextCreatedById: true } }))!;
    const { modelVersion } = await tx.semanticModel.update({
      where: { id: modelId },
      data: {
        generationContext: next,
        generationContextUpdatedById: userId,
        generationContextUpdatedAt: new Date(),
        ...(author || next === null ? {} : { generationContextCreatedById: userId }),
        modelVersion: { increment: 1 },
      },
      select: { modelVersion: true },
    });
    await tx.auditEvent.create({
      data: {
        actorUserId: userId,
        action: `semantic_model.${action}`,
        targetType: 'semantic_model',
        targetId: modelId,
        meta: { semanticModelId: modelId, ...meta, parts: parts.length, length: next?.length ?? 0, modelVersion },
      },
    });
    this.logger.log(`File ${meta.fileId} ${action === 'context_file_added' ? 'added to' : 'removed from'} the context of model ${modelId} by user ${userId} (${parts.length} part(s))`);
  }

  /** Write the context when it differs; false when nothing changed. */
  private async write(
    row: ContextRow,
    input: ContextInput,
    userId: string,
    source: ContextWriteSource,
    opts: { expectedVersion: number; runId?: string; recorded?: Pick<PreparedWrite, 'history' | 'audit'> },
  ): Promise<boolean> {
    const { staged, parts, next, same } = await this.nextOf(row, input, userId);
    if (same) return false;
    const now = new Date();
    const meta = opts.recorded?.history ?? ({ action: 'context_updated', actorUserId: userId, runId: opts.runId, guard: 'context' } as const);
    await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, row.id, meta, async () => {
      const updated = await tx.semanticModel.updateMany({
        where: { id: row.id, modelVersion: opts.expectedVersion },
        data: {
          generationContext: next,
          generationContextUpdatedById: userId,
          generationContextUpdatedAt: now,
          // The first context of a model names its author
          ...(row.generationContextCreatedById || next === null ? {} : { generationContextCreatedById: userId }),
          modelVersion: { increment: 1 },
        },
      });
      if (updated.count === 0) this.stale();
      // A restore brings back what there was; a file that is still read then finds no room
      if (source === 'context_route') await this.assertRoom(tx, row, parts, staged);
      await replaceContextParts(tx, { semanticModelId: row.id }, row.contextParts, parts, { userId, now, staged: new Set(staged.keys()) });
      await this.sections.splitPending(tx, { semanticModelId: row.id });
      await tx.auditEvent.create({
        data: {
          actorUserId: userId,
          action: opts.recorded?.audit.action ?? 'semantic_model.context_updated',
          targetType: 'semantic_model',
          targetId: row.id,
          meta: (opts.recorded?.audit.meta(null) ?? {
            semanticModelId: row.id,
            source,
            parts: parts.length,
            ...(staged.size > 0 ? { filesAdded: staged.size } : {}),
            length: next?.length ?? 0,
            previousLength: row.generationContext?.length ?? 0,
            cleared: next === null,
            modelVersion: opts.expectedVersion + 1,
            ...(opts.runId ? { runId: opts.runId } : {}),
          }) as Prisma.InputJsonValue,
        },
      });
    }));
    this.logger.log(
      `Generation context of model ${row.id} ${next === null ? 'cleared' : `set (${parts.length} part(s), ${next.length} characters)`} by user ${userId} (${source})`,
    );
    return true;
  }

  /** What a write of `input` would store. `same`: the context is that one already. */
  private async nextOf(row: ContextRow, input: ContextInput, userId: string): Promise<{ staged: Map<string, StoredPart>; parts: NextPart[]; next: string | null; same: boolean }> {
    const staged = input.parts ? await this.stagedOf(row, input.parts, userId) : new Map<string, StoredPart>();
    const parts = input.parts ? resolveContextParts([...row.contextParts, ...staged.values()], input.parts) : textAsParts(input.context).map((p): NextPart => ({ ...p, file: null }));
    const next = joinContextParts(parts);
    // One text changes nothing when it is what the AI reads already, however it is split
    const same = input.parts
      ? staged.size === 0 && sameParts(parts, row.contextParts) && parts.every((p) => sameFile(p.file, p.stored ? factsOf(p.stored) : null))
      : next === (row.generationContext ?? null);
    return { staged, parts, next, same };
  }

  /** The uploaded files that the list names and that wait to be saved, by id. Only the person who uploaded one can save it. */
  private async stagedOf(row: ContextRow, parts: NonNullable<ContextInput['parts']>, userId: string): Promise<Map<string, StoredPart>> {
    const known = new Set(row.contextParts.map((p) => p.id));
    const asked = parts.flatMap((p) => (p.id && !known.has(p.id) ? [p.id] : []));
    if (asked.length === 0) return new Map();
    const found = (
      await this.prisma.semanticModelContextPart.findMany({
        where: { id: { in: asked }, stagedModelId: row.id, addedById: userId },
        select: PART_SELECT,
      })
    ).map(withKind);
    if (found.some((p) => p.readStatus === null)) {
      throw contextFileReading('A file is still being read; save the context when it has been read');
    }
    return new Map(found.map((p) => [p.id, p]));
  }

  private async load(modelId: string): Promise<ContextRow> {
    const row = await this.prisma.semanticModel.findUnique({ where: { id: modelId }, select: CONTEXT_SELECT });
    if (!row) throw itemNotFound('semantic_model', modelId);
    return { ...row, contextParts: row.contextParts.map(withKind) };
  }

  private async view(row: ContextRow): Promise<GenerationContextView> {
    const [user, limits] = await Promise.all([
      contextUsers(this.prisma, [row.generationContextCreatedById, row.generationContextUpdatedById, ...row.contextParts.map((p) => p.addedById)]),
      contextLimits(this.settings),
    ]);
    const context = row.generationContext ?? null;
    await this.sections.refresh(row.id);
    const sections = await this.sections.countsOf(row.contextParts.map((p) => p.id));
    return {
      semanticModelId: row.id,
      context,
      parts: row.contextParts.map((part) => contextPartView(part, user, sections)),
      length: context?.length ?? 0,
      createdBy: user(row.generationContextCreatedById),
      updatedBy: user(row.generationContextUpdatedById),
      updatedAt: row.generationContextUpdatedAt ?? null,
      modelVersion: row.modelVersion,
      limits,
    };
  }

  private stale(current?: number): never {
    throw new ConflictException({
      code: 'MODEL_VERSION_STALE',
      message: 'The semantic model changed since you loaded it; reload and try again',
      ...(current !== undefined ? { details: { modelVersion: current } } : {}),
    });
  }
}
