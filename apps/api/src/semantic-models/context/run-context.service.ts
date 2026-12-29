import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { isRegenerationPlan } from '../regeneration/regeneration-types';
import { type ContextPartContent, readableParts, storedRunParts, textAsParts } from './context-parts';

/** A part of the context of a run. The text is content: never logged or audited. */
export interface RunContextPart extends ContextPartContent {
  /** The id the part has, or will have, in the context of the model. */
  id: string;
  /** Of a file Knecta read; null for a text and for a file whose text the browser sent. */
  fileName: string | null;
}

/** What `partsOf` reads of a run row. */
export type RunContextRow = Pick<Prisma.SemanticModelRunGetPayload<object>, 'id' | 'semanticModelId' | 'plan' | 'contextParts' | 'instructions'>;

/** The id of a part that is stored without one (JSON of the run row): the same at every read. */
function partId(runId: string, position: number): string {
  const hex = createHash('sha256').update(`semantic-model-run-part:${runId}:${position}`).digest('hex');
  // The shape of a UUID, version 8 (made by its own rule)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The parts a run stored on its own row; one text when it recorded no parts. Pure. */
export function partsOfRunRow(run: Pick<RunContextRow, 'id' | 'contextParts' | 'instructions'>): RunContextPart[] {
  const parts = storedRunParts(run.contextParts) ?? textAsParts(run.instructions);
  return readableParts(parts.map((part, position) => ({ ...part, id: partId(run.id, position), fileName: null })));
}

/**
 * The one reader of the context of a run, part by part and in order (#1347).
 * Parts without a text are left out: there is nothing to read in them.
 */
@Injectable()
export class RunContextService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The context of a run that makes a model is on the run. A regeneration
   * reads the saved context of its model, or the text it was given in its
   * place (with the instructions of the run, which are one text with it).
   */
  async partsOf(run: RunContextRow): Promise<RunContextPart[]> {
    if (!isRegenerationPlan(run.plan) || run.plan.contextMode === 'override' || !run.semanticModelId) return partsOfRunRow(run);
    const parts = await this.prisma.semanticModelContextPart.findMany({
      where: { semanticModelId: run.semanticModelId, stagedAt: null },
      orderBy: { position: 'asc' },
      select: { id: true, kind: true, title: true, text: true, fileName: true },
    });
    return readableParts(parts);
  }

  /** `partsOf` for a caller that has only the id; none for a run that is gone. */
  async partsOfRun(runId: string): Promise<RunContextPart[]> {
    const run = await this.prisma.semanticModelRun.findUnique({
      where: { id: runId },
      select: { id: true, semanticModelId: true, plan: true, contextParts: true, instructions: true },
    });
    return run ? this.partsOf(run) : [];
  }
}
