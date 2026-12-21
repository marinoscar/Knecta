import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { VerifiedQueriesService } from '../verified-queries/verified-queries.service';
import { buildStarterQuestions, MAX_STARTER_QUESTIONS, modelParts, StarterQuestion, templateQuestions } from './starter-questions';

/** Templates kept in memory for this many ontology and model versions. */
const CACHE_LIMIT = 200;

/**
 * Starter questions of an ontology (DA4.22, #356), for a new chat. No model
 * call: the question text of active verified queries (read through
 * `VerifiedQueriesService.listActiveQuestions`, never the table), then
 * "{metric} by {dimension}" templates over the semantic model, cached per
 * ontology and `source_model_hash`.
 *
 * The caller checks that the ontology is available in the Data Agent. Never
 * logs a question: ids and counts only.
 */
@Injectable()
export class StarterQuestionsService {
  private readonly logger = new Logger(StarterQuestionsService.name);
  private readonly templateCache = new Map<string, string[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly verifiedQueriesService: VerifiedQueriesService,
    @Optional() private readonly systemSettingsService?: SystemSettingsService,
  ) {}

  async getStarterQuestions(ontologyId: string): Promise<StarterQuestion[]> {
    const settings = await this.settings();
    if (!settings.enabled) return [];

    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: {
        id: true,
        sourceModelHash: true,
        semanticModel: { select: { id: true, updatedAt: true, model: true } },
      },
    });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);

    const verified = await this.verifiedQueriesService.listActiveQuestions(ontologyId, MAX_STARTER_QUESTIONS);
    const templates =
      verified.length >= MAX_STARTER_QUESTIONS ? [] : this.templatesFor(ontology, settings.denyPatterns);
    const questions = buildStarterQuestions({ verifiedQuestions: verified.map((v) => v.question), templates });
    // Counts only: a verified question can hold a customer's text
    this.logger.log(
      `starter_questions ontology=${ontologyId} verified=${questions.filter((q) => q.source === 'verified_query').length} ` +
        `templates=${questions.filter((q) => q.source === 'template').length}`,
    );
    return questions;
  }

  private templatesFor(
    ontology: { id: string; sourceModelHash: string | null; semanticModel: { id: string; updatedAt: Date; model: unknown } | null },
    denyPatterns: string[],
  ): string[] {
    if (!ontology.semanticModel) return [];
    const version = ontology.sourceModelHash ?? `updated:${ontology.semanticModel.updatedAt.toISOString()}`;
    const key = `${ontology.id}|${version}|${denyPatterns.join('\u0000')}`;
    const cached = this.templateCache.get(key);
    if (cached) return cached;
    const templates = templateQuestions(modelParts(ontology.semanticModel.model), denyPatterns);
    if (this.templateCache.size >= CACHE_LIMIT) {
      const oldest = this.templateCache.keys().next().value;
      if (oldest !== undefined) this.templateCache.delete(oldest);
    }
    this.templateCache.set(key, templates);
    return templates;
  }

  private async settings(): Promise<{ enabled: boolean; denyPatterns: string[] }> {
    const defaults = resolveDataAgentSettings(undefined);
    if (!this.systemSettingsService) {
      return { enabled: defaults.suggestions.enabled, denyPatterns: defaults.valueIndex.denyPatterns };
    }
    try {
      const raw: any = await this.systemSettingsService.getSettings();
      const dataAgent = resolveDataAgentSettings(raw?.dataAgent);
      return { enabled: dataAgent.suggestions.enabled, denyPatterns: dataAgent.valueIndex.denyPatterns };
    } catch (error) {
      this.logger.warn(`Could not read Data Agent settings, using defaults: ${(error as Error).message}`);
      return { enabled: defaults.suggestions.enabled, denyPatterns: defaults.valueIndex.denyPatterns };
    }
  }
}
