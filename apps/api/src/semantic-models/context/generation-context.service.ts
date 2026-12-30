import { ConflictException, HttpException, HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { itemNotFound } from '../../access/access-items';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { announceModelChange } from '../semantic-model-events';
import { runBulkTransaction } from '../elements/element-batch';
import type { PreparedWrite } from '../elements/prepared-write';
import { ContextPartContent, joinContextParts, readableParts, sameParts, textAsParts } from './context-parts';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

/** A user as the context response shows them. */
export interface ContextUser {
  id: string;
  name: string | null;
}

/** One part of a context as the response shows it. */
export interface ContextPartView extends ContextPartContent {
  id: string;
  addedBy: ContextUser | null;
  addedAt: Date;
}

/** A part as it is sent; the id of a stored part keeps who added it and when. */
export type ContextPartInput = ContextPartContent & { id?: string };

/** What replaces a context: the list of parts, or one text. */
export type ContextInput = { parts?: ContextPartInput[]; context?: string };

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

const CONTEXT_SELECT = {
  id: true,
  status: true,
  modelVersion: true,
  generationContext: true,
  generationContextCreatedById: true,
  generationContextUpdatedById: true,
  generationContextUpdatedAt: true,
  contextParts: {
    select: { id: true, kind: true, title: true, text: true, addedById: true, addedAt: true },
    orderBy: { position: 'asc' },
  },
} as const;

type StoredPart = ContextPartContent & { id: string; addedById: string | null; addedAt: Date };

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

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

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

  /** Write the context when it differs; false when nothing changed. */
  private async write(
    row: ContextRow,
    input: ContextInput,
    userId: string,
    source: ContextWriteSource,
    opts: { expectedVersion: number; runId?: string; recorded?: Pick<PreparedWrite, 'history' | 'audit'> },
  ): Promise<boolean> {
    const parts: ContextPartInput[] = input.parts ? readableParts(input.parts) : textAsParts(input.context);
    const next = joinContextParts(parts);
    // One text changes nothing when it is what the AI reads already, however it is split
    if (input.parts ? sameParts(parts, row.contextParts) : next === (row.generationContext ?? null)) return false;
    const now = new Date();
    const kept = new Map(row.contextParts.map((p) => [p.id, p]));
    const rows = parts.map((p, position) => {
      const stored = p.id ? kept.get(p.id) : undefined;
      // An id counts once and only for a part of this model
      if (stored) kept.delete(stored.id);
      return {
        ...(stored ? { id: stored.id } : {}),
        semanticModelId: row.id,
        position,
        kind: p.kind,
        title: p.title,
        text: p.text,
        addedById: stored ? stored.addedById : userId,
        addedAt: stored ? stored.addedAt : now,
      };
    });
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
      // Positions are unique per model, so the list is replaced, not updated in place
      await tx.semanticModelContextPart.deleteMany({ where: { semanticModelId: row.id } });
      if (rows.length > 0) await tx.semanticModelContextPart.createMany({ data: rows });
      await tx.auditEvent.create({
        data: {
          actorUserId: userId,
          action: opts.recorded?.audit.action ?? 'semantic_model.context_updated',
          targetType: 'semantic_model',
          targetId: row.id,
          meta: (opts.recorded?.audit.meta(null) ?? {
            semanticModelId: row.id,
            source,
            parts: rows.length,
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
      `Generation context of model ${row.id} ${next === null ? 'cleared' : `set (${rows.length} part(s), ${next.length} characters)`} by user ${userId} (${source})`,
    );
    return true;
  }

  private async load(modelId: string): Promise<ContextRow> {
    const row = (await this.prisma.semanticModel.findUnique({ where: { id: modelId }, select: CONTEXT_SELECT })) as ContextRow | null;
    if (!row) throw itemNotFound('semantic_model', modelId);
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
    return {
      semanticModelId: row.id,
      context,
      parts: row.contextParts.map(({ addedById, ...part }) => ({ ...part, addedBy: user(addedById) })),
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
