import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { startAiUsage } from '../../ai-usage/ai-usage-context';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService } from '../../llm/llm.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { RateLimiter } from '../../oauth/rate-limiter';
import { firstSentence } from '../../semantic-models/domains/domain-document';
import {
  DOMAIN_SUGGEST_RATE_LIMIT,
  DOMAIN_SUGGEST_RATE_WINDOW_MS,
  domainsChatModel,
  hitDomainSuggestRateLimit,
  resolveSemanticModelAgentConfig,
} from '../../semantic-models/domains/domains-llm';
import { KNECTA_ANNOTATION, type ConceptDocument } from './business.types';
import { BusinessOntologyReadService, type StoredConcept } from './business-ontology-read.service';
import { conceptDomain, listedDomains } from './business-domains';
import { datasetDomains, mappedDatasetDomain } from './business-seed';
import { MAX_SUGGEST_CONCEPTS, suggestConceptDomains, type SuggestExistingDomain } from './domain-suggestion';
import type { SuggestBusinessDomainsBody } from './dto/business.dto';

/** Links sent with one suggestion call. */
const MAX_SUGGEST_LINKS = 2000;

export interface DomainSuggestion {
  concept: string;
  displayName: string | null;
  currentDomain: string | null;
  domain: string;
  /** One short sentence from the model; null for a domain taken from the semantic model. */
  reason: string | null;
  source: 'semantic_model' | 'ai';
  /** True when no concept of the ontology is in this domain yet. */
  newDomain: boolean;
}

export interface DomainSuggestionResult {
  layerVersion: number;
  suggestions: DomainSuggestion[];
  /** Entity concepts in scope that have no domain and got no suggestion. */
  unassigned: string[];
  /** The suggested domains with the number of concepts suggested for each. */
  domains: Array<{ name: string; existing: boolean; concepts: number }>;
  report: {
    fromModel: number;
    fromAi: number;
    /** Placements of the model's answer that were not kept (unknown names, repeats, domains over the limit). */
    dropped: number;
    /** The model call failed twice: only the semantic model's domains are suggested. */
    fallback?: 'llm_error' | 'invalid_response';
    /** Why no model call was made although concepts were left. */
    skippedAi?: 'disabled';
    /** More concepts than one call places: the first 400 by name were sent. */
    truncated?: boolean;
    remaining?: number;
  };
  usage: { promptTokens: number; completionTokens: number };
}

const lc = (s: string) => s.toLowerCase();
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function displayNameOf(doc: ConceptDocument): string | null {
  const v = doc.annotations?.[KNECTA_ANNOTATION.displayName];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/**
 * Domain suggestions for the concepts of a business ontology (SMQ.20, #483).
 *
 * Read-only: it reads the layer through BusinessOntologyReadService and
 * returns suggestions. It never writes a concept and never imports the write
 * service (apps/api/test/architecture/business-ontology.spec.ts): a person
 * applies what they keep with `POST /business/domains/assign`. The only row
 * it creates is its audit event.
 *
 * Privacy: logs and audit entries hold ids, counts and token numbers, never a
 * description, a reason or a prompt.
 */
@Injectable()
export class DomainSuggestionService {
  private readonly logger = new Logger(DomainSuggestionService.name);
  readonly suggestLimiter = new RateLimiter('business.domain-suggestions', DOMAIN_SUGGEST_RATE_LIMIT, DOMAIN_SUGGEST_RATE_WINDOW_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: BusinessOntologyReadService,
    private readonly llmService: LlmService,
    private readonly systemSettingsService: SystemSettingsService,
  ) {}

  /** Counts one suggestion for the user; 429 (`details.retryAfterSeconds`) over the limit. */
  async checkRateLimit(userId: string): Promise<void> {
    await hitDomainSuggestRateLimit(this.suggestLimiter, userId);
  }

  /**
   * `POST /business/domains/suggest`.
   * (a) No model: a concept whose mapping reads one dataset takes that
   *     dataset's domain from the semantic model.
   * (b) One model call (phase `domains`) for the entity concepts left.
   * 409 `LLM_NOT_CONFIGURED` only when (b) is needed and no model can be built.
   */
  async suggest(ontologyId: string, body: SuggestBusinessDomainsBody, userId: string): Promise<DomainSuggestionResult> {
    return startAiUsage({ userId, feature: 'domain_suggestions', sourceType: 'ontology', sourceId: ontologyId }, () =>
      this.suggestFor(ontologyId, body, userId),
    );
  }

  private async suggestFor(ontologyId: string, body: SuggestBusinessDomainsBody, userId: string): Promise<DomainSuggestionResult> {
    const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    const entities = layer.concepts.filter((c) => c.document.type === 'EntityType').sort((a, b) => byName(a.name, b.name));
    const entityNames = new Set(entities.map((c) => c.name));
    const current = new Map(entities.map((c) => [c.name, conceptDomain(c.document)]));

    // Domains the ontology has, with the spelling it uses and some members. Of a
    // listed one the name only: its description never enters a prompt.
    const ontologyDomains = new Map<string, SuggestExistingDomain>(
      listedDomains(layer.document).map((d) => [lc(d.name), { name: d.name, members: [] }]),
    );
    for (const c of layer.concepts) {
      const d = conceptDomain(c.document);
      if (!d) continue;
      const entry = ontologyDomains.get(lc(d)) ?? { name: d, members: [] };
      if (entityNames.has(c.name)) entry.members.push(c.name);
      ontologyDomains.set(lc(d), entry);
    }
    const spelling = (name: string) => ontologyDomains.get(lc(name))?.name ?? name;

    const scope = body.scope ?? 'unassigned';
    const inScope = entities.filter((c) => scope === 'all' || !current.get(c.name));
    const suggestions: DomainSuggestion[] = [];
    const suggest = (c: StoredConcept, domain: string, reason: string | null, source: DomainSuggestion['source']) => {
      suggestions.push({
        concept: c.name,
        displayName: displayNameOf(c.document),
        currentDomain: current.get(c.name) ?? null,
        domain,
        reason,
        source,
        newDomain: !ontologyDomains.has(lc(domain)),
      });
    };

    // (a) From the semantic model
    const fromData = datasetDomains(layer.ontology.semanticModel);
    const modelDomains = new Map<string, SuggestExistingDomain>();
    const left: StoredConcept[] = [];
    for (const c of inScope) {
      const found = mappedDatasetDomain(c.mapping, fromData);
      if (!found) {
        left.push(c);
        continue;
      }
      const domain = spelling(found);
      const entry = modelDomains.get(lc(domain)) ?? { name: domain, members: [] };
      entry.members.push(c.name);
      modelDomains.set(lc(domain), entry);
      // Already there: nothing to suggest, and nothing to ask the model
      if (current.get(c.name) !== domain) suggest(c, domain, null, 'semantic_model');
    }
    const fromModel = suggestions.length;

    // (b) One model call for the rest
    const report: DomainSuggestionResult['report'] = { fromModel, fromAi: 0, dropped: 0 };
    const usage = { promptTokens: 0, completionTokens: 0 };
    let calls = 0;
    const settings = resolveSemanticModelSettings((await this.systemSettingsService.getSettings())?.semanticModel).domains;
    if (left.length > 0 && !settings.enabled) {
      report.skippedAi = 'disabled';
    } else if (left.length > 0) {
      const llm = await domainsChatModel(
        this.llmService,
        () => resolveSemanticModelAgentConfig(this.llmService, this.systemSettingsService, body.llmProvider),
        this.logger,
      );
      const batch = left.slice(0, MAX_SUGGEST_CONCEPTS);
      if (left.length > batch.length) {
        report.truncated = true;
        report.remaining = left.length - batch.length;
      }
      const batchNames = new Set(batch.map((c) => c.name));
      const existingDomains = [...ontologyDomains.values()];
      for (const d of modelDomains.values()) if (!ontologyDomains.has(lc(d.name))) existingDomains.push(d);
      const result = await suggestConceptDomains(llm, {
        ontologyName: layer.document.name,
        concepts: batch.map((c) => ({
          name: c.name,
          displayName: displayNameOf(c.document),
          description: firstSentence(c.document.description, 160),
          parent: (c.document.extends ?? []).find((p) => p !== c.name && entityNames.has(p)) ?? null,
        })),
        links: this.links(entities, entityNames, batchNames),
        existingDomains: existingDomains.sort((a, b) => byName(a.name, b.name)),
        max: settings.max,
      });
      calls = result.calls;
      usage.promptTokens = result.usage.prompt;
      usage.completionTokens = result.usage.completion;
      report.dropped = result.dropped;
      if (result.fallback) report.fallback = result.fallback;
      const byConcept = new Map(batch.map((c) => [c.name, c]));
      for (const s of result.suggestions) {
        const c = byConcept.get(s.concept);
        if (!c || current.get(c.name) === s.domain) continue;
        suggest(c, s.domain, s.reason, 'ai');
      }
      report.fromAi = suggestions.length - fromModel;
    }

    suggestions.sort((a, b) => byName(a.concept, b.concept));
    const suggested = new Set(suggestions.map((s) => s.concept));
    const counts = new Map<string, { name: string; existing: boolean; concepts: number }>();
    for (const s of suggestions) {
      const entry = counts.get(s.domain) ?? { name: s.domain, existing: !s.newDomain, concepts: 0 };
      entry.concepts += 1;
      counts.set(s.domain, entry);
    }

    await this.audit(userId, ontologyId, {
      ontologyId,
      layerVersion: layer.model?.version ?? 0,
      scope,
      inScope: inScope.length,
      ...report,
      llmCalls: calls,
      ...usage,
    });
    this.logger.log(
      `Ontology ${ontologyId}: domains suggested (${scope}): ${fromModel} from the semantic model, ${report.fromAi} from the model, ` +
        `${report.dropped} dropped, ${calls} call(s)${report.fallback ? `, fallback ${report.fallback}` : ''}`,
    );

    return {
      layerVersion: layer.model?.version ?? 0,
      suggestions,
      unassigned: inScope.filter((c) => !current.get(c.name) && !suggested.has(c.name)).map((c) => c.name),
      domains: [...counts.values()].sort((a, b) => byName(a.name, b.name)),
      report,
      usage,
    };
  }

  /** Links between entity concepts as name pairs, each pair once, where an end is a concept to place. */
  private links(entities: StoredConcept[], entityNames: Set<string>, batch: Set<string>): Array<{ from: string; to: string }> {
    const seen = new Set<string>();
    const out: Array<{ from: string; to: string }> = [];
    for (const c of entities) {
      for (const r of c.document.relationships ?? []) {
        for (const role of r.roles ?? []) {
          const to = role?.concept;
          if (typeof to !== 'string' || to === c.name || !entityNames.has(to)) continue;
          if (!batch.has(c.name) && !batch.has(to)) continue;
          const id = `${c.name}\u0000${to}`;
          if (seen.has(id)) continue;
          seen.add(id);
          out.push({ from: c.name, to });
          if (out.length >= MAX_SUGGEST_LINKS) return out;
        }
      }
    }
    return out;
  }

  /** Counts and token numbers only. */
  private async audit(actorUserId: string, ontologyId: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId, action: 'ontology.business_domains_suggested', targetType: 'ontology', targetId: ontologyId, meta: meta as Prisma.InputJsonValue },
      });
    } catch (error) {
      this.logger.warn(`Audit of the domain suggestion for ontology ${ontologyId} failed: ${error instanceof Error ? error.name : 'Error'}`);
    }
  }
}
