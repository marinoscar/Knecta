import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { startAiUsage } from '../../ai-usage/ai-usage-context';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService } from '../../llm/llm.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { RateLimiter } from '../../oauth/rate-limiter';
import { AgentService } from '../agent/agent.service';
import { checkOssieDocument, ossieSpecColumns } from '../agent/osi/ossie-document';
import { validateOssieDocument } from '../agent/osi/ossie-schema-validator';
import type { RunDomainsReport } from '../agent/report/run-report';
import { stableJson } from '../elements/element-document';
import { requireModelVersion, throwStaleModelVersion } from '../elements/semantic-model-elements.service';
import { ModelConnections } from '../access/model-connections';
import { announceModelChange } from '../semantic-model-events';
import type { PutDomainsBody, SuggestDomainsBody } from '../dto/domains.dto';
import {
  DomainAssignments,
  DomainEntry,
  DomainProblem,
  DomainState,
  MAX_DOMAIN_REASON,
  domainDatasets,
  domainRelationshipPairs,
  readDomains,
  validateDomainState,
  writeDomains,
} from './domain-document';
import { suggestDomains } from './suggest-domains';
import { ModelContextService, typedContext } from '../context/model-context.service';
import { resolveRequestContext } from '../context/generation-context';
import { DOMAIN_SUGGEST_RATE_LIMIT, DOMAIN_SUGGEST_RATE_WINDOW_MS, domainsChatModelWithWindow, hitDomainSuggestRateLimit } from './domains-llm';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';
import { runBulkTransaction } from '../elements/element-batch';

export { DOMAIN_SUGGEST_RATE_LIMIT, DOMAIN_SUGGEST_RATE_WINDOW_MS };

const lc = (s: string) => s.trim().toLowerCase();

export interface DomainsView {
  modelVersion: number;
  domains: Array<DomainEntry & { datasetCount: number }>;
  unassignedCount: number;
  datasets: Array<{
    name: string;
    label: string | null;
    schema: string | null;
    description: string;
    domain: string | null;
    reason: string | null;
  }>;
}

/** The domains of a document as the API returns them. Pure. */
export function domainsView(document: unknown, modelVersion: number, state: DomainState = readDomains(document)): DomainsView {
  const count = new Map<string, number>();
  for (const a of Object.values(state.assignments)) if (a.domain) count.set(a.domain, (count.get(a.domain) ?? 0) + 1);
  const datasets = domainDatasets(document).map((d) => ({
    name: d.name,
    label: d.label,
    schema: d.schema,
    description: d.description,
    domain: state.assignments[d.name]?.domain ?? null,
    reason: state.assignments[d.name]?.reason ?? null,
  }));
  return {
    modelVersion,
    domains: state.domains.map((d) => ({ ...d, datasetCount: count.get(d.name) ?? 0 })),
    unassignedCount: datasets.filter((d) => !d.domain).length,
    datasets,
  };
}

export interface DomainChange {
  domains: DomainEntry[];
  assignments: DomainAssignments;
  problems: DomainProblem[];
  counts: { domains: number; added: number; renamed: number; removed: number; accepted: number; edited: number; datasetsMoved: number };
}

/**
 * The next domain state from the current one and a `PUT` body. Pure.
 *
 * - `previousName` renames a domain: the datasets it held follow, unless the
 *   body assigns them elsewhere.
 * - A domain of the model that the body does not list is removed; its
 *   datasets become unassigned unless the body reassigns them (a merge).
 * - A new domain gets origin `user` and status `edited`, or, with `origin:
 *   "ai"` (a suggestion the user applies), origin `ai` and status `accepted`;
 *   a domain whose name or description changed keeps its origin and becomes
 *   `edited`; `status: "accepted"` accepts an unchanged `suggested` domain.
 * - `origin` is a problem when it is anything but `ai` on a new domain, or
 *   differs from the origin of an existing one: a client never changes it.
 * - An assignment's `reason` (at most 200 characters after trimming) is
 *   stored with the dataset when the assignment sets a domain. Without one, a
 *   dataset this call moves keeps no reason from where it was.
 */
export function planDomainChange(current: DomainState, datasetNames: string[], body: PutDomainsBody): DomainChange {
  const problems: DomainProblem[] = [];
  const wanted: Record<string, { domain: string | null; reason?: string }> = {};
  body.assignments.forEach((a, i) => {
    if (Object.prototype.hasOwnProperty.call(wanted, a.dataset)) {
      problems.push({ pointer: `/assignments/${i}`, message: `Dataset "${a.dataset}" is assigned twice` });
    }
    const reason = typeof a.reason === 'string' ? a.reason.trim() : '';
    if (reason.length > MAX_DOMAIN_REASON) {
      problems.push({ pointer: `/assignments/${i}/reason`, message: `A reason has at most ${MAX_DOMAIN_REASON} characters` });
    }
    wanted[a.dataset] = { domain: a.domain === null ? null : a.domain.trim(), ...(reason ? { reason } : {}) };
  });
  problems.push(...validateDomainState(body.domains, wanted, datasetNames));

  const prevByKey = new Map(current.domains.map((d) => [lc(d.name), d]));
  const claimed = new Map<DomainEntry, number>();
  const source: Array<DomainEntry | undefined> = body.domains.map(() => undefined);
  // Renames claim their domain first, so `{ name: "B", previousName: "A" }` next to a new "A" reads as written
  body.domains.forEach((d, i) => {
    if (d.previousName === undefined) return;
    const prev = prevByKey.get(lc(d.previousName));
    if (!prev) {
      problems.push({ pointer: `/domains/${i}/previousName`, message: `Domain "${d.previousName}" is not in the model` });
    } else if (claimed.has(prev)) {
      problems.push({ pointer: `/domains/${i}/previousName`, message: `Domain "${prev.name}" is renamed twice (entry ${claimed.get(prev)})` });
    } else {
      claimed.set(prev, i);
      source[i] = prev;
    }
  });
  body.domains.forEach((d, i) => {
    if (d.previousName !== undefined || typeof d.name !== 'string') return;
    const prev = prevByKey.get(lc(d.name));
    if (prev && !claimed.has(prev)) {
      claimed.set(prev, i);
      source[i] = prev;
    }
  });

  const counts = { domains: 0, added: 0, renamed: 0, removed: 0, accepted: 0, edited: 0, datasetsMoved: 0 };
  const domains: DomainEntry[] = [];
  const renamedTo = new Map<string, string>();
  body.domains.forEach((d, i) => {
    const name = String(d.name ?? '').trim();
    const prev = source[i];
    if (!prev) {
      counts.added += 1;
      if (d.origin !== undefined && d.origin !== 'ai') {
        problems.push({ pointer: `/domains/${i}/origin`, message: 'The origin of a new domain can only be "ai"' });
      }
      // An applied suggestion: the user confirmed it by saving it
      const fromAi = d.origin === 'ai';
      domains.push({ name, description: (d.description ?? '').trim(), origin: fromAi ? 'ai' : 'user', status: fromAi ? 'accepted' : 'edited' });
      return;
    }
    if (d.origin !== undefined && d.origin !== prev.origin) {
      problems.push({ pointer: `/domains/${i}/origin`, message: `The origin of domain "${prev.name}" cannot be changed` });
    }
    const description = d.description === undefined ? prev.description : d.description.trim();
    const renamed = name !== prev.name;
    const changed = renamed || description !== prev.description;
    let status = prev.status;
    if (changed) {
      status = 'edited';
      counts.edited += 1;
    } else if (d.status === 'accepted' && prev.status === 'suggested') {
      status = 'accepted';
      counts.accepted += 1;
    }
    if (renamed) counts.renamed += 1;
    renamedTo.set(lc(prev.name), name);
    domains.push({ name, description, origin: prev.origin, status });
  });
  counts.removed = current.domains.filter((d) => !claimed.has(d)).length;
  counts.domains = domains.length;

  const assignments: DomainAssignments = {};
  for (const dataset of datasetNames) {
    const before = current.assignments[dataset] ?? { domain: null };
    // Where the dataset stands if the body says nothing about it: its domain under its new name, or nowhere
    const carried = before.domain ? (renamedTo.get(lc(before.domain)) ?? null) : null;
    const explicit = Object.prototype.hasOwnProperty.call(wanted, dataset);
    const target = explicit ? wanted[dataset].domain : carried;
    const moved = lc(target ?? '') !== lc(carried ?? '');
    if (moved) counts.datasetsMoved += 1;
    const given = explicit && target ? wanted[dataset].reason : undefined;
    const reason = given ?? (!moved && target ? before.reason : undefined);
    assignments[dataset] = { domain: target, ...(reason ? { reason } : {}) };
  }
  return { domains, assignments, problems, counts };
}

/**
 * SMQ.19 (#482): the business domains of a semantic model: read, replace in
 * one validated write, and suggest with the `domains` model (writes nothing).
 * The domains live in the Ossie document as Knecta extension data
 * (`domain-document.ts`); they are not part of the model hash or of an
 * element's content, so a change here never marks an element edited or an
 * ontology out of date.
 *
 * Privacy: logs and audit entries hold ids and counts, never a description,
 * a reason or a prompt.
 */
@Injectable()
export class SemanticModelDomainsService {
  private readonly logger = new Logger(SemanticModelDomainsService.name);
  readonly suggestLimiter = new RateLimiter('semantic-model.domain-suggestions', DOMAIN_SUGGEST_RATE_LIMIT, DOMAIN_SUGGEST_RATE_WINDOW_MS);
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmService: LlmService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly agentService: AgentService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly modelContext?: ModelContextService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  private async load(semanticModelId: string) {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, name: true, status: true, model: true, modelVersion: true },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    return model;
  }

  /** `GET /domains`. */
  async get(semanticModelId: string): Promise<DomainsView> {
    const model = await this.load(semanticModelId);
    return domainsView(model.model, model.modelVersion);
  }

  /** `PUT /domains`: the whole wanted state, in one validated write. */
  async replace(semanticModelId: string, body: PutDomainsBody, expectedVersion: number | undefined, person: PersonActor): Promise<DomainsView> {
    const { id: userId } = person;
    const version = requireModelVersion(expectedVersion);
    const model = await this.load(semanticModelId);
    assertModelNotDeleting(model);
    if (model.modelVersion !== version) throwStaleModelVersion(model.modelVersion);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });

    const current = readDomains(model.model);
    const datasetNames = domainDatasets(model.model).map((d) => d.name);
    const change = planDomainChange(current, datasetNames, body);
    if (change.problems.length > 0) {
      throw new UnprocessableEntityException({
        code: 'DOMAINS_INVALID',
        message: 'The domains are not valid',
        problems: change.problems,
        details: { problems: change.problems },
      });
    }

    const next = writeDomains(model.model, change.domains, change.assignments);
    if (stableJson(next) === stableJson(model.model)) {
      return domainsView(model.model, model.modelVersion);
    }
    // The domains are extension data: the document must be as valid as it was
    const checked = checkOssieDocument(next);
    if (!checked.schema.valid && validateOssieDocument(model.model).valid) {
      throw new UnprocessableEntityException({
        code: 'OSSIE_SCHEMA_INVALID',
        message: 'The semantic model would no longer match the Ossie schema',
        problems: checked.schema.problems,
        details: { problems: checked.schema.problems },
      });
    }
    const stored = checked.document;

    await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, { action: 'domains_changed', actorUserId: userId, guard: this.connections.guard(person) }, async () => {
      // The version check and the write are one statement: a concurrent change makes it match no row
      const bumped = await tx.semanticModel.updateMany({
        where: { id: semanticModelId, modelVersion: version },
        data: { model: stored as Prisma.InputJsonValue, modelVersion: { increment: 1 }, ...ossieSpecColumns(checked) },
      });
      if (bumped.count === 0) throwStaleModelVersion();
      // No element row changes: the domain keys are not part of an element's content
      await tx.auditEvent.create({
        data: {
          actorUserId: userId,
          action: 'semantic_model.domains_changed',
          targetType: 'semantic_model',
          targetId: semanticModelId,
          meta: { semanticModelId, modelVersion: version + 1, ...change.counts } as Prisma.InputJsonValue,
        },
      });
    }));
    announceModelChange(this.events, semanticModelId, userId);
    this.logger.log(`Model ${semanticModelId}: domains changed (version ${version + 1}): ${JSON.stringify(change.counts)}`);
    return domainsView(stored, version + 1);
  }

  /** Counts one suggestion for the user; 429 (`details.retryAfterSeconds`) over the limit. */
  async checkSuggestRateLimit(userId: string): Promise<void> {
    await hitDomainSuggestRateLimit(this.suggestLimiter, userId);
  }

  /**
   * `POST /domains/suggest`: suggest domains for the stored model with the
   * `domains` model. Writes nothing: the caller applies what it keeps with
   * `PUT /domains`. A domain whose name the model already has is returned as
   * that domain (`existing: true`).
   */
  async suggest(semanticModelId: string, body: SuggestDomainsBody, person: PersonActor) {
    return startAiUsage({ userId: person.id, feature: 'domain_suggestions', sourceType: 'semantic_model', sourceId: semanticModelId }, () =>
      this.suggestFor(semanticModelId, body, person),
    );
  }

  private async suggestFor(semanticModelId: string, body: SuggestDomainsBody, person: PersonActor) {
    const { id: userId } = person;
    const model = await this.load(semanticModelId);
    assertModelNotDeleting(model);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    const current = readDomains(model.model);
    const datasets = domainDatasets(model.model);
    const settings = resolveSemanticModelSettings((await this.systemSettingsService.getSettings())?.semanticModel).domains;

    const skippedReason = !settings.enabled ? 'domains_disabled' : datasets.length < 2 ? 'fewer_than_two_datasets' : null;
    if (skippedReason) {
      const report: RunDomainsReport = {
        answer: 'skipped',
        suggested: 0,
        fromSchema: 0,
        fromAi: 0,
        unassignedDatasets: 0,
        droppedNames: 0,
        skippedReason,
      };
      return this.suggestion(model.model, model.modelVersion, current, [], {}, report, { prompt: 0, completion: 0 });
    }

    // SMC.7: this step reads the generation context like every other one
    const saved = await this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { generationContext: true } });
    const { llm, window } = await this.domainsModel(body.llmProvider);
    const request = { semanticModelId, ...resolveRequestContext(saved?.generationContext, undefined), windowTokens: window?.windowTokens ?? null, person };
    // It groups every dataset: of a large context it reads what is about no table in particular
    const instructions = await (this.modelContext ? await this.modelContext.open(request) : typedContext(request)).forTables([]);
    const result = await suggestDomains({
      llm,
      modelName: model.name,
      datasets,
      relationships: domainRelationshipPairs(model.model),
      instructions,
      window,
      max: settings.max,
    });

    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_model.domains_suggested',
        targetType: 'semantic_model',
        targetId: semanticModelId,
        meta: {
          semanticModelId,
          modelVersion: model.modelVersion,
          ...result.report,
          llmCalls: result.calls,
          promptTokens: result.usage.prompt,
          completionTokens: result.usage.completion,
        } as unknown as Prisma.InputJsonValue,
      },
    });
    this.logger.log(
      `Model ${semanticModelId}: domains suggested (${result.report.answer}${result.report.fallback ? `, fallback ${result.report.fallback}` : ''}): ` +
        `${result.report.suggested} domains, ${result.report.unassignedDatasets} datasets unassigned, ${result.calls} call(s)`,
    );
    return this.suggestion(model.model, model.modelVersion, current, result.domains, result.assignments, result.report, result.usage);
  }

  private suggestion(
    document: unknown,
    modelVersion: number,
    current: DomainState,
    suggested: DomainEntry[],
    assignments: DomainAssignments,
    report: RunDomainsReport,
    usage: { prompt: number; completion: number },
  ) {
    const existing = new Map(current.domains.map((d) => [lc(d.name), d]));
    const canonical = (name: string | null) => (name ? (existing.get(lc(name))?.name ?? name) : null);
    const count = new Map<string, number>();
    for (const a of Object.values(assignments)) {
      const name = canonical(a.domain);
      if (name) count.set(name, (count.get(name) ?? 0) + 1);
    }
    const datasets = domainDatasets(document).map((d) => ({
      name: d.name,
      label: d.label,
      schema: d.schema,
      description: d.description,
      domain: canonical(assignments[d.name]?.domain ?? null),
      reason: assignments[d.name]?.reason ?? null,
      currentDomain: current.assignments[d.name]?.domain ?? null,
    }));
    return {
      modelVersion,
      domains: suggested.map((d) => {
        const mine = existing.get(lc(d.name));
        return mine
          ? { ...mine, datasetCount: count.get(mine.name) ?? 0, existing: true }
          : { ...d, datasetCount: count.get(d.name) ?? 0, existing: false };
      }),
      unassignedCount: datasets.filter((d) => !d.domain).length,
      datasets,
      assignments: datasets.map((d) => ({ dataset: d.name, domain: d.domain, reason: d.reason })),
      report,
      usage: { promptTokens: usage.prompt, completionTokens: usage.completion },
    };
  }

  /** The chat model of the `domains` phase; 409 LLM_NOT_CONFIGURED when none can be built. */
  private async domainsModel(llmProvider?: string) {
    return domainsChatModelWithWindow(this.llmService, () => this.agentService.resolveAgentConfig(llmProvider), this.logger);
  }
}
