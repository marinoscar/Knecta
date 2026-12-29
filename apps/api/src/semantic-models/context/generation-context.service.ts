import { ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { announceModelChange } from '../semantic-model-events';
import { runBulkTransaction } from '../elements/element-batch';
import type { PreparedWrite } from '../elements/prepared-write';
import { CONTEXT_FILE_SELECT, factsOf, fileView, MAX_CONTEXT_FILES, sameFile, toFileColumns, type ContextFileColumns, type ContextFileFacts, type ContextFileView } from './context-file-facts';
import { ContextPartContent, countWords, isBlank, joinContextParts, sameParts, textAsParts, type ContextPartWrite } from './context-parts';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';
import { ContextSectionsService, type SectionCounts } from './sections/context-sections.service';

/** A user as the context response shows them. */
export interface ContextUser {
  id: string;
  name: string | null;
}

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

/** A whole part; the id of a stored part keeps who added it and when. `file`: what a restore brings back of a file. */
export type ContextPartInput = ContextPartContent & { id?: string; file?: ContextFileFacts | null };

/** What replaces a context: the list of parts, or one text. */
export type ContextInput = { parts?: (ContextPartInput | ContextPartWrite)[]; context?: string };

/** What the reading of a file gave: its text, empty when it could not be read. */
export interface ReadContextFile {
  text: string;
  file: ContextFileFacts;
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
}

/** Where a context write came from (audit meta). */
export type ContextWriteSource = 'context_route' | 'regeneration_run' | 'restore';

const PART_SELECT = { id: true, position: true, kind: true, title: true, text: true, addedById: true, addedAt: true, ...CONTEXT_FILE_SELECT } as const;

const CONTEXT_SELECT = {
  id: true,
  status: true,
  modelVersion: true,
  generationContext: true,
  generationContextCreatedById: true,
  generationContextUpdatedById: true,
  generationContextUpdatedAt: true,
  contextParts: {
    // A file that waits to be saved is not in the context yet
    where: { stagedAt: null },
    select: PART_SELECT,
    orderBy: { position: 'asc' },
  },
} as const;

type StoredPart = ContextPartContent & ContextFileColumns & { id: string; position: number; addedById: string | null; addedAt: Date };
/** What a write stores of one part. `stored`: the row that stays, with its id and who added it. */
type NextPart = ContextPartContent & { stored?: StoredPart; file: ContextFileFacts | null };

/** Larger than any position: rows moved up by it are out of the way of the new positions, which are unique per model. */
const OUT_OF_THE_WAY = 1_000_000;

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

export const contextFileNotFound = () => new NotFoundException({ code: 'CONTEXT_FILE_NOT_FOUND', message: 'The context has no such file' });

export const contextFileLimit = () =>
  new ConflictException({
    code: 'CONTEXT_FILE_LIMIT',
    message: `A semantic model can have at most ${MAX_CONTEXT_FILES} context files`,
    details: { maxFiles: MAX_CONTEXT_FILES },
  });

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
    @Optional() sections?: ContextSectionsService,
  ) {
    this.sections = sections ?? new ContextSectionsService(prisma);
  }

  async get(modelId: string): Promise<GenerationContextView> {
    const row = await this.load(modelId);
    return this.view(row);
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
   * transaction. False when the file was removed meanwhile: nothing changes.
   */
  async addReadFile(modelId: string, partId: string, { text, file }: ReadContextFile, userId: string, prove: (tx: Prisma.TransactionClient) => Promise<void>): Promise<boolean> {
    const added = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, modelId, { action: 'context_updated', actorUserId: userId }, async () => {
      await prove(tx);
      const parts = await tx.semanticModelContextPart.findMany({ where: { semanticModelId: modelId, stagedAt: null }, select: PART_SELECT, orderBy: { position: 'asc' } });
      const waiting = await tx.semanticModelContextPart.findFirst({ where: { id: partId, semanticModelId: modelId, stagedAt: { not: null } }, select: PART_SELECT });
      if (!waiting) return false;
      const position = (parts.at(-1)?.position ?? -1) + 1;
      const { count } = await tx.semanticModelContextPart.updateMany({
        where: { id: partId, stagedAt: { not: null } },
        data: { position, stagedAt: null, text, ...toFileColumns(file) },
      });
      if (count === 0) return false;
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
      return true;
    }));
    if (added) announceModelChange(this.events, modelId, userId);
    return added;
  }

  /** Takes a file out of the context; false when none of its files has this id. */
  async removeFile(modelId: string, partId: string, userId: string): Promise<boolean> {
    const removed = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, modelId, { action: 'context_updated', actorUserId: userId }, async () => {
      const parts = await tx.semanticModelContextPart.findMany({ where: { semanticModelId: modelId, stagedAt: null }, select: PART_SELECT, orderBy: { position: 'asc' } });
      const part = parts.find((p) => p.id === partId && p.fileName !== null);
      if (!part) return false;
      await tx.semanticModelContextPart.deleteMany({ where: { id: partId } });
      await this.storeJoined(tx, modelId, parts.filter((p) => p !== part), userId, 'context_file_removed', { fileId: partId, kind: part.kind });
      return true;
    }));
    if (removed) announceModelChange(this.events, modelId, userId);
    return removed;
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
    const staged = input.parts ? await this.stagedOf(row, input.parts, userId) : new Map<string, StoredPart>();
    const parts = input.parts ? this.resolve(row, input.parts, staged) : textAsParts(input.context).map((p): NextPart => ({ ...p, file: null }));
    // Uploaded files are saved only into a list that stays within the limit, whatever it leaves out
    if (staged.size > 0 && parts.filter((p) => p.kind !== 'text').length > MAX_CONTEXT_FILES) throw contextFileLimit();
    const next = joinContextParts(parts);
    // One text changes nothing when it is what the AI reads already, however it is split
    const same = input.parts
      ? staged.size === 0 && sameParts(parts, row.contextParts) && parts.every((p) => sameFile(p.file, p.stored ? factsOf(p.stored) : null))
      : next === (row.generationContext ?? null);
    if (same) return false;
    const now = new Date();
    const stays = new Set(parts.map((p) => p.stored?.id));
    const removed = row.contextParts.filter((p) => !stays.has(p.id)).map((p) => p.id);
    const meta = opts.recorded?.history ?? ({ action: 'context_updated', actorUserId: userId, runId: opts.runId } as const);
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
      if (removed.length > 0) await tx.semanticModelContextPart.deleteMany({ where: { id: { in: removed } } });
      // Rows that stay are changed in place: a file keeps its id, and its text is not written again
      await tx.semanticModelContextPart.updateMany({ where: { semanticModelId: row.id, stagedAt: null }, data: { position: { increment: OUT_OF_THE_WAY } } });
      const added: Prisma.SemanticModelContextPartCreateManyInput[] = [];
      for (const [position, { stored, kind, title, text, file }] of parts.entries()) {
        if (!stored) {
          added.push({ semanticModelId: row.id, position, kind, title, text, ...toFileColumns(file), addedById: userId, addedAt: now });
          continue;
        }
        const facts = factsOf(stored);
        const splitAgain = text !== stored.text || title !== stored.title || kind !== stored.kind || !sameFile(file, facts);
        const { count } = await tx.semanticModelContextPart.updateMany({
          where: { id: stored.id, semanticModelId: row.id, ...(staged.has(stored.id) ? { stagedAt: { not: null } } : {}) },
          data: {
            position,
            stagedAt: null,
            ...(kind === stored.kind ? {} : { kind }),
            ...(title === stored.title ? {} : { title }),
            ...(text === stored.text ? {} : { text }),
            ...(sameFile(file, facts) ? {} : toFileColumns(file)),
            ...(splitAgain ? { sectionsSplitterVersion: null } : {}),
          },
        });
        // A staged file that was taken back, or saved by another request, since it was read
        if (count === 0) throw contextFileNotFound();
      }
      if (added.length > 0) await tx.semanticModelContextPart.createMany({ data: added });
      await this.sections.splitPending(tx, { semanticModelId: row.id, stagedAt: null });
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

  /** The uploaded files that the list names and that wait to be saved, by id. Only the person who uploaded one can save it. */
  private async stagedOf(row: ContextRow, parts: NonNullable<ContextInput['parts']>, userId: string): Promise<Map<string, StoredPart>> {
    const known = new Set(row.contextParts.map((p) => p.id));
    const asked = parts.flatMap((p) => (p.id && !known.has(p.id) ? [p.id] : []));
    if (asked.length === 0) return new Map();
    const found = await this.prisma.semanticModelContextPart.findMany({
      where: { id: { in: asked }, semanticModelId: row.id, stagedAt: { not: null }, addedById: userId },
      select: PART_SELECT,
    });
    if (found.some((p) => p.readStatus === null)) {
      throw new ConflictException({ code: 'CONTEXT_FILE_READING', message: 'A file is still being read; save the context when it has been read' });
    }
    return new Map(found.map((p) => [p.id, p]));
  }

  /** The list as it will be stored: an entry without a text is the part as it is, and a typed one without text is left out. */
  private resolve(row: ContextRow, parts: NonNullable<ContextInput['parts']>, staged: ReadonlyMap<string, StoredPart>): NextPart[] {
    // An id counts once, and only for a part of this model
    const open = new Map([...row.contextParts.map((p) => [p.id, p] as const), ...staged]);
    return parts.flatMap((p): NextPart[] => {
      const stored = p.id ? open.get(p.id) : undefined;
      if (stored) open.delete(stored.id);
      const facts = stored ? factsOf(stored) : null;
      const given = 'file' in p ? p.file : undefined;
      const unreadable = isBlank(p.text ?? '') && facts?.readStatus === 'unreadable';
      if (given === undefined && (p.text === undefined || unreadable)) {
        if (!stored) throw contextFileNotFound();
        return [{ stored, kind: stored.kind, title: stored.title, text: stored.text, file: facts }];
      }
      const text = p.text ?? '';
      if (isBlank(text) && given?.readStatus !== 'unreadable') return [];
      const kind = p.kind ?? stored?.kind ?? 'text';
      // Another text is not what was read of the file
      const file = given !== undefined ? given : facts && kind !== 'text' && stored!.text === text ? facts : null;
      return [{ stored, kind, title: p.title ?? '', text, file }];
    });
  }

  private async load(modelId: string): Promise<ContextRow> {
    const row = (await this.prisma.semanticModel.findUnique({ where: { id: modelId }, select: CONTEXT_SELECT })) as ContextRow | null;
    if (!row) throw new NotFoundException(`Semantic model with ID ${modelId} not found`);
    return row;
  }

  private async view(row: ContextRow): Promise<GenerationContextView> {
    const ids = [row.generationContextCreatedById, row.generationContextUpdatedById, ...row.contextParts.map((p) => p.addedById)].filter((x): x is string => !!x);
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: [...new Set(ids)] } },
          select: { id: true, displayName: true, providerDisplayName: true, email: true },
        })
      : [];
    const user = (id: string | null): ContextUser | null => {
      if (!id) return null;
      const u = (users ?? []).find((x: any) => x.id === id) as any;
      return { id, name: u ? u.displayName || u.providerDisplayName || u.email || null : null };
    };
    const context = row.generationContext ?? null;
    await this.sections.refresh(row.id);
    const sections = await this.sections.countsOf(row.contextParts.map((p) => p.id));
    return {
      semanticModelId: row.id,
      context,
      parts: row.contextParts.map((part) => {
        const { id, kind, title, text, addedById, addedAt } = part;
        return {
          id, kind, title, text, addedBy: user(addedById), addedAt, ...fileView(part),
          words: kind === 'text' ? null : countWords(text),
          sections: sections.get(id) ?? { total: 0, general: 0, targeted: 0 },
        };
      }),
      length: context?.length ?? 0,
      createdBy: user(row.generationContextCreatedById),
      updatedBy: user(row.generationContextUpdatedById),
      updatedAt: row.generationContextUpdatedAt ?? null,
      modelVersion: row.modelVersion,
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
