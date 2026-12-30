import { Injectable, Optional } from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { requestBudgetSignal } from '../../common/request-budget';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import type { ModelWindow } from '../../llm/registered-model-facts';
import { ModelConnections } from '../access/model-connections';
import type { SourceRef } from '../sources/dataset-source';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import type { PromptContext } from './context-block';
import { contextContent } from './context-content';
import {
  SectionIndex,
  assertGeneralFits,
  callBudgetTokens,
  chooseSections,
  contextPlan,
  generalFits,
  selectedPrefix,
  targetedBlock,
  wholeContext,
  type CallTable,
  type ContextSection,
} from './context-selection';
import { estimateContextTokens } from './context-window';
import type { RequestContextSource } from './generation-context';
import { outputAllowance } from './phase-windows';
import { RunContextService } from './run-context.service';
import { NAMES_WAIT_IN_REQUEST_MS, SchemaTablesService } from './schema-tables.service';
import { pacer } from '../../common/utils/yield-to-event-loop';
import { ContextSectionsService } from './sections/context-sections.service';
import { sectionMatcher, type SectionMatch } from './sections/match-sections';
import { modelVocabulary, placesOf, tablesOfDatasets } from './sections/section-vocabulary';

/** With the model that answers (`windowOf`): what a call gets depends on its window and on the most it writes. */
export interface ContextRequest extends ModelWindow {
  semanticModelId: string;
  /** What `resolveRequestContext` gave. */
  context: string | null;
  contextUsed: RequestContextSource;
  /** Whose request it is: only their connections are asked for the names of other tables. */
  person: PersonActor;
}

/** The context of one request, or one job, on a stored model. Every call of it starts with the same text. */
export interface OpenedContext {
  /** For a call about these tables; none for a call about no table. `promptCharacters`: size of the prompt without its context. */
  forTables(tables: readonly CallTable[], promptCharacters?: number): Promise<PromptContext>;
  /** `sources`: of the model, for a caller that has them. */
  forDatasets(datasets: readonly unknown[], of?: { promptCharacters?: number; sources?: readonly SourceRef[] }): Promise<PromptContext>;
}

/** Sections whose text is read at once to match them again. */
const TEXTS_READ_AT_ONCE = 250;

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
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettingsService: SystemSettingsService,
    @Optional() sections?: ContextSectionsService,
    @Optional() sources?: SemanticModelSourcesService,
    @Optional() parts?: RunContextService,
    @Optional() private readonly schemaTables?: SchemaTablesService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
    this.sections = sections ?? new ContextSectionsService(prisma);
    this.sources = sources ?? new SemanticModelSourcesService(prisma);
    this.parts = parts ?? new RunContextService(prisma);
  }

  /** 422 `CONTEXT_EXCEEDS_MODEL_WINDOW` when what goes to every call does not fit one. */
  async open({ semanticModelId, context, contextUsed, person, ...model }: ContextRequest): Promise<OpenedContext> {
    if (!context) return always(null);
    const { context: shares, llm } = resolveSemanticModelSettings((await this.systemSettingsService.getSettings())?.semanticModel);
    const plan = contextPlan(estimateContextTokens(context.length), model.windowTokens, shares, outputAllowance(model, llm.maxOutputTokens));
    if (plan.mode === 'whole') {
      const { notes, documents } = contextUsed === 'model' ? contextContent(await this.parts.sourcesOfModel(semanticModelId)) : { notes: '', documents: [] };
      // Without a file it is what the person typed, and goes as it is
      return always(documents.length > 0 ? wholeContext(notes, documents) : context);
    }
    const files = { semanticModelId, kind: { not: 'text' as const } };
    if (contextUsed !== 'model' || !(await this.prisma.semanticModelContextPart.count({ where: files }))) {
      assertGeneralFits(plan, context.length, []);
      return always(context);
    }

    await this.sections.refresh(semanticModelId);
    const typed = await this.prisma.semanticModelContextPart.findMany({
      where: { semanticModelId, kind: 'text' },
      orderBy: { position: 'asc' },
      select: { id: true, kind: true, title: true, text: true },
    });
    const { notes } = contextContent(typed);
    const all = await this.sectionsOf(files);
    let general = all.filter((section) => section.scope === 'general');
    if (!generalFits(plan, notes.length, general)) general = await this.withoutOtherTables(semanticModelId, general, person);
    assertGeneralFits(plan, notes.length, general);
    const texts = await this.textsOf(general);
    const prefix = selectedPrefix(notes, general, ({ id }) => texts.get(id) ?? '');
    const index = new SectionIndex(all.filter((section) => section.scope === 'targeted'));

    const forTables = async (tables: readonly CallTable[], promptCharacters = 0): Promise<PromptContext> => {
      const { sent } = chooseSections(index.about(tables), callBudgetTokens(plan, promptCharacters), prefix.length);
      const chosen = await this.textsOf(sent);
      return { prefix, targeted: targetedBlock(sent, ({ id }) => chosen.get(id) ?? '') };
    };
    return {
      forTables,
      forDatasets: async (datasets, { sources, promptCharacters } = {}) =>
        forTables(tablesOfDatasets(datasets, sources ?? (await this.sources.sourcesOf(semanticModelId))), promptCharacters),
    };
  }

  /**
   * Without the sections that name only tables beside those of the model, in
   * the same schemas. Asked only when the general ones do not fit a call: the
   * stored sections know the tables of the model alone, and a data dictionary
   * of a whole schema would else refuse every call.
   */
  private async withoutOtherTables(semanticModelId: string, general: ContextSection[], person: PersonActor): Promise<ContextSection[]> {
    const model = await this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { model: true } });
    if (!model || !this.schemaTables) return general;
    const sources = await this.sources.sourcesOf(semanticModelId);
    const vocabulary = modelVocabulary(model.model, sources);
    const signal = requestBudgetSignal();
    const { tables } = await this.schemaTables.othersThan(await this.connections.usable(person, placesOf(vocabulary, sources)), { waitMs: NAMES_WAIT_IN_REQUEST_MS, signal });
    if (tables.length === 0) return general;
    const match = sectionMatcher([...vocabulary, ...tables]);
    const pause = pacer();
    const kept: ContextSection[] = [];
    for (let at = 0; at < general.length; at += TEXTS_READ_AT_ONCE) {
      const batch = general.slice(at, at + TEXTS_READ_AT_ONCE);
      const texts = await this.textsOf(batch);
      for (const section of batch) {
        if (!match({ heading: section.heading, text: texts.get(section.id) ?? '' }).notInRun) kept.push(section);
        await pause();
      }
      signal?.throwIfAborted();
    }
    return kept;
  }

  /** In document order, without their texts. */
  private async sectionsOf(files: { semanticModelId: string; kind: { not: 'text' } }): Promise<ContextSection[]> {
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
