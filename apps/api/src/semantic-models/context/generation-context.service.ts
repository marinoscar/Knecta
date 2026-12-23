import { ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { announceModelChange } from '../semantic-model-events';
import { normalizeGenerationContext } from './generation-context';

/** A user as the context response shows them. */
export interface ContextUser {
  id: string;
  name: string | null;
}

/** `GET`/`PUT /api/semantic-models/:id/context`. */
export interface GenerationContextView {
  semanticModelId: string;
  context: string | null;
  length: number;
  createdBy: ContextUser | null;
  updatedBy: ContextUser | null;
  updatedAt: Date | null;
  modelVersion: number;
}

/** Where a context write came from (audit meta). */
export type ContextWriteSource = 'context_route' | 'regeneration_run';

const CONTEXT_SELECT = {
  id: true,
  modelVersion: true,
  generationContext: true,
  generationContextCreatedById: true,
  generationContextUpdatedById: true,
  generationContextUpdatedAt: true,
} as const;

type ContextRow = {
  id: string;
  modelVersion: number;
  generationContext: string | null;
  generationContextCreatedById: string | null;
  generationContextUpdatedById: string | null;
  generationContextUpdatedAt: Date | null;
};

/**
 * SMS.1 (#460): read and write the generation context of a semantic model.
 * The text is never logged or audited; audit meta holds ids and lengths.
 *
 * A change of the context raises the model version, like every other write
 * to the model that is guarded by `If-Match`: the version is the model's one
 * concurrency token, so two people editing the context cannot overwrite each
 * other. Saving the same text again changes nothing and keeps the version.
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
   * `PUT /api/semantic-models/:id/context`: replace the context (empty clears
   * it). `If-Match` is required: 428 when absent, 409 MODEL_VERSION_STALE.
   */
  async put(modelId: string, text: string, expectedVersion: number | undefined, userId: string): Promise<GenerationContextView & { changed: boolean }> {
    if (expectedVersion === undefined) {
      throw new HttpException(
        { code: 'PRECONDITION_REQUIRED', message: 'If-Match with the model version is required' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const row = await this.load(modelId);
    if (row.modelVersion !== expectedVersion) this.stale(row.modelVersion);
    const changed = await this.write(row, text, userId, 'context_route', { expectedVersion });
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
    const changed = await this.write(row, text, userId, 'regeneration_run', { expectedVersion: row.modelVersion, runId });
    return changed ? row.modelVersion + 1 : row.modelVersion;
  }

  /** Write the context when it differs; false when nothing changed. */
  private async write(
    row: ContextRow,
    text: string,
    userId: string,
    source: ContextWriteSource,
    opts: { expectedVersion: number; runId?: string },
  ): Promise<boolean> {
    const next = normalizeGenerationContext(text);
    if (next === (row.generationContext ?? null)) return false;
    const now = new Date();
    const updated = await this.prisma.semanticModel.updateMany({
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
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_model.context_updated',
        targetType: 'semantic_model',
        targetId: row.id,
        meta: {
          semanticModelId: row.id,
          source,
          length: next?.length ?? 0,
          previousLength: row.generationContext?.length ?? 0,
          cleared: next === null,
          modelVersion: opts.expectedVersion + 1,
          ...(opts.runId ? { runId: opts.runId } : {}),
        } as Prisma.InputJsonValue,
      },
    });
    this.logger.log(
      `Generation context of model ${row.id} ${next === null ? 'cleared' : `set (${next.length} characters)`} by user ${userId} (${source})`,
    );
    return true;
  }

  private async load(modelId: string): Promise<ContextRow> {
    const row = (await this.prisma.semanticModel.findUnique({ where: { id: modelId }, select: CONTEXT_SELECT })) as ContextRow | null;
    if (!row) throw new NotFoundException(`Semantic model with ID ${modelId} not found`);
    return row;
  }

  private async view(row: ContextRow): Promise<GenerationContextView> {
    const ids = [row.generationContextCreatedById, row.generationContextUpdatedById].filter((x): x is string => !!x);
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
