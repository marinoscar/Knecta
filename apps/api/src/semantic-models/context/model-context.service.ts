import { Injectable, Optional } from '@nestjs/common';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import type { SourceRef } from '../sources/dataset-source';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import type { PromptContext } from './context-block';
import { contextContent } from './context-content';
import {
  SectionIndex,
  assertGeneralFits,
  chooseSections,
  contextPlan,
  selectedPrefix,
  targetedBlock,
  wholeContext,
  type CallTable,
  type ContextSection,
} from './context-selection';
import { estimateContextTokens } from './context-window';
import type { RequestContextSource } from './generation-context';
import { RunContextService } from './run-context.service';
import { ContextSectionsService } from './sections/context-sections.service';
import type { SectionMatch } from './sections/match-sections';
import { tablesOfDatasets } from './sections/section-vocabulary';

export interface ContextRequest {
  semanticModelId: string;
  /** What `resolveRequestContext` gave. */
  context: string | null;
  contextUsed: RequestContextSource;
  /** Of the model that answers; null when not known. */
  windowTokens: number | null;
}

/** The context of one request, or one job, on a stored model. Every call of it starts with the same text. */
export interface OpenedContext {
  /** For a call about these tables; none for a call about no table. */
  forTables(tables: readonly CallTable[]): Promise<PromptContext>;
  /** `sources`: of the model, for a caller that has them. */
  forDatasets(datasets: readonly unknown[], sources?: readonly SourceRef[]): Promise<PromptContext>;
}

const always = (context: PromptContext): OpenedContext => ({
  forTables: async () => context,
  forDatasets: async () => context,
});

/** The context as one text, the same for every call: what a person typed. */
export const typedContext = ({ context }: Pick<ContextRequest, 'context'>): OpenedContext => always(context);

/**
 * SCE.5 (#1339): the saved context of a model for the calls about its elements:
 * whole when it is small beside the window of the model that answers, else the
 * notes, the general sections and the sections about the datasets of the call.
 * The choice and its limits are those of a run (`context-selection.ts`); here
 * the sections are stored, and only the text that is sent is read. No text is
 * logged or audited.
 */
@Injectable()
export class ModelContextService {
  private readonly sections: ContextSectionsService;
  private readonly sources: SemanticModelSourcesService;
  private readonly parts: RunContextService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettingsService: SystemSettingsService,
    @Optional() sections?: ContextSectionsService,
    @Optional() sources?: SemanticModelSourcesService,
    @Optional() parts?: RunContextService,
  ) {
    this.sections = sections ?? new ContextSectionsService(prisma);
    this.sources = sources ?? new SemanticModelSourcesService(prisma);
    this.parts = parts ?? new RunContextService(prisma);
  }

  /** 422 `CONTEXT_EXCEEDS_MODEL_WINDOW` when what goes to every call does not fit one. */
  async open({ semanticModelId, context, contextUsed, windowTokens }: ContextRequest): Promise<OpenedContext> {
    if (!context) return always(null);
    const shares = resolveSemanticModelSettings((await this.systemSettingsService.getSettings())?.semanticModel).context;
    const plan = contextPlan(estimateContextTokens(context.length), windowTokens, shares);
    if (plan.mode === 'whole') {
      const { notes, documents } = contextUsed === 'model' ? contextContent(await this.parts.sourcesOfModel(semanticModelId)) : { notes: '', documents: [] };
      // Without a file it is what the person typed, and goes as it is
      return always(documents.length > 0 ? wholeContext(notes, documents) : context);
    }
    const files = { semanticModelId, stagedAt: null, kind: { not: 'text' as const } };
    if (contextUsed !== 'model' || !(await this.prisma.semanticModelContextPart.count({ where: files }))) {
      assertGeneralFits(plan, context.length, []);
      return always(context);
    }

    await this.sections.refresh(semanticModelId);
    const typed = await this.prisma.semanticModelContextPart.findMany({
      where: { semanticModelId, stagedAt: null, kind: 'text' },
      orderBy: { position: 'asc' },
      select: { id: true, kind: true, title: true, text: true },
    });
    const { notes } = contextContent(typed);
    const all = await this.sectionsOf(files);
    const general = all.filter((section) => section.scope === 'general');
    assertGeneralFits(plan, notes.length, general);
    const texts = await this.textsOf(general);
    const prefix = selectedPrefix(notes, general, ({ id }) => texts.get(id) ?? '');
    const index = new SectionIndex(all.filter((section) => section.scope === 'targeted'));

    const forTables = async (tables: readonly CallTable[]): Promise<PromptContext> => {
      const { sent } = chooseSections(index.about(tables), plan.budgetTokens, prefix.length);
      const chosen = await this.textsOf(sent);
      return { prefix, targeted: targetedBlock(sent, ({ id }) => chosen.get(id) ?? '') };
    };
    return {
      forTables,
      forDatasets: async (datasets, sources) => forTables(tablesOfDatasets(datasets, sources ?? (await this.sources.sourcesOf(semanticModelId)))),
    };
  }

  /** In document order, without their texts. */
  private async sectionsOf(files: { semanticModelId: string; stagedAt: null; kind: { not: 'text' } }): Promise<ContextSection[]> {
    const parts = await this.prisma.semanticModelContextPart.findMany({
      where: files,
      orderBy: { position: 'asc' },
      select: {
        id: true,
        title: true,
        sections: { orderBy: { position: 'asc' }, select: { id: true, position: true, heading: true, chars: true, scope: true, targets: true } },
      },
    });
    return parts.flatMap(({ id: partId, title, sections }, part) =>
      sections.map(({ id, position, heading, chars, scope, targets }) => ({
        id,
        partId,
        title,
        order: [part, position] as const,
        heading,
        chars,
        scope,
        targets: targets as unknown as SectionMatch['targets'],
      })),
    );
  }

  private async textsOf(sections: readonly ContextSection[]): Promise<Map<string, string>> {
    if (sections.length === 0) return new Map();
    const rows = await this.prisma.semanticModelContextSection.findMany({ where: { id: { in: sections.map(({ id }) => id) } }, select: { id: true, text: true } });
    return new Map(rows.map(({ id, text }) => [id, text]));
  }
}
