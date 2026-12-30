import { Injectable, Logger, Optional } from '@nestjs/common';
import { itemNotFound } from '../../access/access-items';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { VerifiedQueriesService } from '../verified-queries/verified-queries.service';
import { BusinessOntologyReadService } from '../business/business-ontology-read.service';
import { DEFINITION_CANDIDATES, definitionQuestions } from './definition-questions';
import { buildStarterQuestions, MAX_STARTER_QUESTIONS, modelParts, StarterQuestion, templateDimensions, templateQuestions } from './starter-questions';

/** Templates kept in memory for this many ontology and model versions. */
const CACHE_LIMIT = 200;

/**
 * Starter questions of an ontology (DA4.22, #356), for a new chat. No model
 * call: the question text of active verified queries (read through
 * `VerifiedQueriesService.listActiveQuestions`, never the table), then
 * "{metric} by {dimension}" templates over the semantic model, cached per
 * ontology, `source_model_hash` and version of the business model (its display
 * names of fields win over the labels, #856). An ontology with business
 * concepts and no semantic model gets questions about its definitions (BF.5).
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
    @Optional() private readonly businessReadService?: BusinessOntologyReadService,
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
    if (!ontology) throw itemNotFound('ontology', ontologyId);

    const verified = await this.verifiedQueriesService.listActiveQuestions(ontologyId, MAX_STARTER_QUESTIONS);
    const templates =
      verified.length >= MAX_STARTER_QUESTIONS ? [] : await this.templatesFor(ontology, settings.denyPatterns);
    const questions = buildStarterQuestions({ verifiedQuestions: verified.map((v) => v.question), templates });
    // Counts only: a verified question can hold a customer's text
    this.logger.log(
      `starter_questions ontology=${ontologyId} verified=${questions.filter((q) => q.source === 'verified_query').length} ` +
        `templates=${questions.filter((q) => q.source === 'template').length}`,
    );
    return questions;
  }

  private async templatesFor(
    ontology: { id: string; sourceModelHash: string | null; semanticModel: { id: string; updatedAt: Date; model: unknown } | null },
    denyPatterns: string[],
  ): Promise<string[]> {
    if (!ontology.semanticModel) return this.definitionsFor(ontology.id);
    // The built model, and the model as it is: the templates are read from the latter, so every server agrees (SRV.1)
    const version = `${ontology.sourceModelHash}|${ontology.semanticModel.updatedAt.toISOString()}`;
    const layer = await this.layerVersion(ontology.id);
    const key = `${ontology.id}|${version}|${layer}|${denyPatterns.join('\u0000')}`;
    const cached = this.templateCache.get(key);
    if (cached) return cached;
    const parts = modelParts(ontology.semanticModel.model);
    const dimensions = templateDimensions(parts, denyPatterns);
    const names = layer === null ? null : await this.fieldNames(ontology.id, dimensions.map((d) => d.dimension.dataset));
    const templates = templateQuestions(parts, denyPatterns, names ?? undefined, dimensions);
    // Without the business names (a failed read) the labels are used this once
    if (this.businessReadService && names === null) return templates;
    if (this.templateCache.size >= CACHE_LIMIT) {
      const oldest = this.templateCache.keys().next().value;
      if (oldest !== undefined) this.templateCache.delete(oldest);
    }
    this.templateCache.set(key, templates);
    return templates;
  }

  /** "What is a Supplier?" for the first concepts that have a definition; empty when they cannot be read. */
  private async definitionsFor(ontologyId: string): Promise<string[]> {
    if (!this.businessReadService) return [];
    const page = await this.businessReadService
      .listConcepts(ontologyId, { offset: 0, limit: DEFINITION_CANDIDATES })
      .catch((error) => this.withoutNames(ontologyId, error));
    return page ? definitionQuestions(page.concepts, MAX_STARTER_QUESTIONS) : [];
  }

  /** Version of the business model, part of the cache key; null when it cannot be read. */
  private async layerVersion(ontologyId: string): Promise<number | null> {
    if (!this.businessReadService) return null;
    return this.businessReadService.getLayerVersion(ontologyId).catch((error) => this.withoutNames(ontologyId, error));
  }

  private async fieldNames(ontologyId: string, datasets: string[]): Promise<ReadonlyMap<string, string> | null> {
    if (!this.businessReadService) return null;
    return this.businessReadService.attributeDisplayNames(ontologyId, datasets).catch((error) => this.withoutNames(ontologyId, error));
  }

  private withoutNames(ontologyId: string, error: unknown): null {
    this.logger.warn(`starter_questions ontology=${ontologyId} business names not read: ${error instanceof Error ? error.name : 'error'}`);
    return null;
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
