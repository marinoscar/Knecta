import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { isRegenerationPlan } from '../regeneration/regeneration-types';
import { contentId } from './content-id';
import { CONTEXT_FILE_SELECT, type ContextFileColumns } from './context-file-facts';
import { CONTEXT_KIND_SELECT, toKindColumns, withKind } from './context-part-kind';
import { joinContextParts, readableParts, storedRunParts, textAsParts, type ContextPartContent } from './context-parts';
import { normalizeGenerationContext } from './generation-context';
import { plannedContext } from '../sources/generation-plan';

/** A part of the context of a run. The text is content: never logged or audited. */
export interface RunContextPart extends ContextPartContent {
  /** The id the part has, or will have, in the context of the model; made up for one that is `unsaved`. */
  id: string;
  /** A text given to one regeneration, its instructions or a context in place of the saved one: no part of the model. */
  unsaved?: true;
  /** Of a file Knecta read; null for a text and for a file whose text the browser sent. */
  fileName: string | null;
}

/** A part with what is known of its file; one that Knecta could not read has an empty text. */
export interface RunContextSource extends RunContextPart {
  /** Of a PDF Knecta read. */
  pageStarts: number[] | null;
  /** Why nothing of the file could be read. */
  readCode: string | null;
}

/** A part as it is stored for a run: `id` is null for one of an older run, which is no row of its own. */
export type StoredRunPart = ContextPartContent & ContextFileColumns & { id: string | null; isSql?: never };

export const RUN_CONTEXT_SELECT = { id: true, semanticModelId: true, plan: true, contextParts: true, instructions: true } as const satisfies Prisma.SemanticModelRunSelect;

/** What the context of a run is read from. */
export type RunContextRow = Prisma.SemanticModelRunGetPayload<{ select: typeof RUN_CONTEXT_SELECT }>;

const PART = { id: true, ...CONTEXT_KIND_SELECT, title: true, text: true, ...CONTEXT_FILE_SELECT } as const satisfies Prisma.SemanticModelContextPartSelect;

/** The columns of a part that is no file Knecta read. */
export const NO_FILE: ContextFileColumns = {
  fileName: null, mime: null, bytes: null, sha256: null, readStatus: null, readCode: null, pages: null, pagesWithoutText: null, chars: null, pageStarts: null,
};

/** A stored part as the AI steps read it. */
export const toSource = ({ id, kind, title, text, fileName, pageStarts, readCode }: ContextPartContent & Partial<ContextFileColumns> & { id: string }): RunContextSource => ({
  id,
  kind,
  title,
  text,
  fileName: fileName ?? null,
  pageStarts: Array.isArray(pageStarts) ? (pageStarts as number[]) : null,
  readCode: readCode ?? null,
});

/** The id of a part that is stored without one: the same at every read, so the evidence of a file can name it. */
const partId = (runId: string, position: number): string => contentId(`semantic-model-run-part:${runId}:${position}`);

/** The parts of a new run that no draft holds, in the transaction that creates it. */
export async function addRunParts(tx: Prisma.TransactionClient, runId: string, parts: readonly ContextPartContent[], userId: string): Promise<void> {
  if (parts.length === 0) return;
  await tx.semanticModelContextPart.createMany({
    data: parts.map(({ kind, title, text }, position) => ({ runId, position, ...toKindColumns(kind), title, text, addedById: userId })),
  });
}

/**
 * The one reader of the context of a run, part by part and in order (#1340, #1347).
 * A run that makes a model owns its parts until the model is saved, which then
 * owns them; one from before #1340 has them in its own row.
 */
@Injectable()
export class RunContextService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every part of what the run reads, also a file that could not be read. A
   * regeneration reads the saved context of its model, or the text it was given
   * in its place (`plan.contextMode`); the instructions of the run come after it.
   */
  async sourcesOf(run: RunContextRow): Promise<RunContextSource[]> {
    const isRegeneration = isRegenerationPlan(run.plan);
    const parts: (ContextPartContent & Partial<StoredRunPart>)[] =
      (isRegeneration ? await this.partsOfRegeneration(run) : await this.storedPartsOf(run)) ?? textAsParts(run.instructions);
    // The model of a new run is saved with these ids; a regeneration saves none of its own parts
    return parts.map((part, position) => ({
      ...toSource({ ...part, id: part.id ?? partId(run.id, position) }),
      ...(isRegeneration && !part.id ? { unsaved: true as const } : {}),
    }));
  }

  /** `sourcesOf` without the parts that have no text. */
  async partsOf(run: RunContextRow): Promise<RunContextPart[]> {
    return readableParts(await this.sourcesOf(run)).map(({ id, kind, title, text, fileName, unsaved }) => ({ id, kind, title, text, fileName, ...(unsaved ? { unsaved } : {}) }));
  }

  /** The saved context of a model, part by part, also a file that could not be read. */
  async sourcesOfModel(semanticModelId: string): Promise<RunContextSource[]> {
    return (await this.savedPartsOf(semanticModelId)).map(toSource);
  }

  /** The parts that are rows of the run: until its model is saved. */
  async ownPartsOf(runId: string): Promise<(StoredRunPart & { id: string })[]> {
    return (await this.prisma.semanticModelContextPart.findMany({ where: { runId }, select: PART, orderBy: { position: 'asc' } })).map(withKind);
  }

  /** `partsOf` for a caller that has only the id; none for a run that is gone. */
  async partsOfRun(runId: string): Promise<RunContextPart[]> {
    const run = await this.rowOf(runId);
    return run ? this.partsOf(run) : [];
  }

  /** `sourcesOf` for a caller that has only the id. */
  async sourcesOfRun(runId: string): Promise<RunContextSource[]> {
    const run = await this.rowOf(runId);
    return run ? this.sourcesOf(run) : [];
  }

  private rowOf(runId: string): Promise<RunContextRow | null> {
    return this.prisma.semanticModelRun.findUnique({ where: { id: runId }, select: RUN_CONTEXT_SELECT });
  }

  /**
   * Every part of a run that makes a model, also a file that could not be read.
   * Null when no parts are known: a regeneration, an older run that recorded only
   * a text, and one whose model got another context since.
   */
  async storedPartsOf(run: RunContextRow): Promise<StoredRunPart[] | null> {
    if (isRegenerationPlan(run.plan)) return null;
    const own = await this.ownPartsOf(run.id);
    if (own.length > 0) return own;
    const older = storedRunParts(run.contextParts);
    if (older) return older.map((part) => ({ ...NO_FILE, ...part, id: null }));
    // One from before #1340 that recorded no parts read one text, or none
    if (!run.semanticModelId || !plannedContext(run.plan)) return null;
    const saved = await this.savedPartsOf(run.semanticModelId);
    return joinContextParts(saved) === run.instructions ? saved : null;
  }

  private async partsOfRegeneration(run: RunContextRow): Promise<ContextPartContent[] | null> {
    // A text given in the place of the context is one text with the instructions
    const plan = isRegenerationPlan(run.plan) ? run.plan : null;
    if (!run.semanticModelId || plan?.contextMode === 'override') return null;
    const saved = await this.savedPartsOf(run.semanticModelId);
    if (plan?.instructionsFrom !== undefined) return [...saved, ...textAsParts(run.instructions?.slice(plan.instructionsFrom))];
    // A run from before #1339 did not record where its instructions start
    const context = normalizeGenerationContext(joinContextParts(saved)) ?? '';
    const read = run.instructions ?? '';
    const rest = read.startsWith(context) ? read.slice(context.length) : null;
    // The context changed since the run started: its files are read as they are now
    if (rest === null || (context !== '' && rest !== '' && !rest.startsWith('\n\n'))) return saved;
    return [...saved, ...textAsParts(rest.trim())];
  }

  private async savedPartsOf(semanticModelId: string): Promise<(StoredRunPart & { id: string })[]> {
    return (await this.prisma.semanticModelContextPart.findMany({ where: { semanticModelId }, select: PART, orderBy: { position: 'asc' } })).map(withKind);
  }
}
