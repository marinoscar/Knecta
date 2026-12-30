import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { trace, Span, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { isAdministrator } from '../access/access-actor';
import { reaches, type AccessItemType, type AccessLevel } from '../access/access-items';
import { AccessService } from '../access/access.service';
import { mayCreateConnections } from '../connections/connection-creation.guard';
import { ontologyAccessOf } from '../data-agent/ontology-availability';
import { importsOf } from '../data-imports/imports-of';
import { PrismaService } from '../prisma/prisma.service';
import { AvailableModelsService } from '../llm/available-models.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings } from '../common/schemas/settings.schema';
import { isOutOfDate } from '../semantic-models/utils/semantic-model-hash';
import { DoctorReadService } from '../ontologies/doctor/doctor-read.service';
import { deriveLastAnswer } from '../data-agent/utils/derive-last-answer';
import { PERMISSIONS, PermissionName } from '../common/constants/roles.constants';
import { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import {
  HomeAttentionItem,
  HomeAttentionSeverity,
  HomeCounts,
  HomeOntology,
  HomeRecentChat,
  HomeSectionName,
  HomeSetup,
  HomeSetupRun,
  HomeState,
  HomeSummary,
} from './dto/home-summary.dto';

const tracer = trace.getTracer('enterprise-app-api');

/** At most this many ontologies are offered on home. */
export const HOME_MAX_ONTOLOGIES = 20;
/** At most this many recent chats. */
export const HOME_MAX_RECENT_CHATS = 5;
/** At most this many attention items. */
export const HOME_MAX_ATTENTION = 5;
/** A failed semantic model run is shown for this long. */
export const HOME_FAILED_RUN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const ACTIVE_RUN_STATUSES = ['pending', 'planning', 'executing'] as const;
const SEVERITY_RANK: Record<HomeAttentionSeverity, number> = { error: 0, warning: 1, info: 2 };

interface StateFacts {
  state: HomeState;
  connectionCount: number;
}

/** Outcome of one section: its value, or null and the failure. */
type Settled<T> = { ok: true; value: T } | { ok: false };

/**
 * `GET /api/home/summary` (HOME.2, #399): everything the home page shows, in
 * one request. Each section is computed in parallel and only when the caller
 * holds its permission; a section that throws is null and named in
 * `sectionErrors`. The number of database queries does not grow with the
 * number of ontologies or chats (grouped queries, `where in`). Connections,
 * semantic models and ontologies are those the caller has access to (ACC.7, #1381).
 *
 * Never returns, logs or traces a question, SQL, a value-index value or a
 * concept description. Logs and span attributes hold ids, kinds, counts and
 * timings only. A read: no audit entry.
 */
@Injectable()
export class HomeService {
  private readonly logger = new Logger(HomeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly availableModels: AvailableModelsService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly doctor: DoctorReadService,
    private readonly access: AccessService,
  ) {}

  async getSummary(user: RequestUser): Promise<HomeSummary> {
    return tracer.startActiveSpan('home.summary', { kind: SpanKind.INTERNAL }, async (span) => {
      const startedAt = Date.now();
      try {
        const can = (p: PermissionName) => user.permissions.includes(p);
        const canChats = can(PERMISSIONS.DATA_AGENT_READ);
        const canOntologies = canChats && can(PERMISSIONS.ONTOLOGIES_READ);
        const sectionErrors: HomeSectionName[] = [];

        const [stateR, ontologiesR, chatsR, attentionR, countsR] = await Promise.all([
          this.section(user.id, 'state', (s) => this.computeState(user, can, s)),
          canOntologies ? this.section(user.id, 'ontologies', (s) => this.computeOntologies(user, s)) : skipped<HomeOntology[]>(),
          canChats ? this.section(user.id, 'recentChats', (s) => this.computeRecentChats(user, s)) : skipped<HomeRecentChat[]>(),
          this.section(user.id, 'attention', (s) => this.computeAttention(user, can, s)),
          this.section(user.id, 'counts', (s) => this.computeCounts(user, can, s)),
        ]);

        const ontologies = valueOf(ontologiesR, 'ontologies', sectionErrors);
        const recentChats = valueOf(chatsR, 'recentChats', sectionErrors);
        const attention = valueOf(attentionR, 'attention', sectionErrors);
        const counts = valueOf(countsR, 'counts', sectionErrors);
        const facts = valueOf(stateR, 'state', sectionErrors);
        const canCreateConnections = can(PERMISSIONS.CONNECTIONS_WRITE) && (await this.mayCreate(user));

        // Without the state facts, fall back on what the ontologies section saw.
        const state: HomeState = facts?.state ?? (ontologies && ontologies.length > 0 ? 'ready' : 'setup');

        let setup: HomeSetup | null = null;
        if (facts && state !== 'ready' && state !== 'nothing_shared') {
          const setupR = await this.section(user.id, 'setup', (s) => this.computeSetup(facts, user, can, s));
          setup = valueOf(setupR, 'setup', sectionErrors);
        }

        const defaultOntologyId = pickDefaultOntology(ontologies, recentChats);

        span.setAttributes({
          'home.state': state,
          'home.ontologies.count': ontologies?.length ?? -1,
          'home.recent_chats.count': recentChats?.length ?? -1,
          'home.attention.count': attention?.length ?? -1,
          'home.section_errors.count': sectionErrors.length,
          'home.duration_ms': Date.now() - startedAt,
        });
        span.setStatus({ code: SpanStatusCode.OK });
        this.logger.debug(
          `Home summary for user ${user.id}: state=${state} ontologies=${ontologies?.length ?? 'null'} ` +
            `chats=${recentChats?.length ?? 'null'} attention=${attention?.length ?? 'null'} ` +
            `errors=[${sectionErrors.join(',')}] in ${Date.now() - startedAt}ms`,
        );

        return {
          state,
          defaultOntologyId,
          ontologies,
          recentChats,
          attention,
          counts,
          canCreateConnections,
          setup,
          sectionErrors,
        };
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: errorClass(error) });
        throw error;
      } finally {
        span.end();
      }
    });
  }

  /** The rule of `POST /connections`. When the switch cannot be read the page still loads, without the offer. */
  private async mayCreate(user: RequestUser): Promise<boolean> {
    try {
      return await mayCreateConnections(user, this.systemSettingsService);
    } catch (error) {
      this.logger.warn(`Home summary for user ${user.id}: the connection switch could not be read (${errorClass(error)})`);
      return false;
    }
  }

  // ─── Sections ───

  /**
   * ready: a ready, available ontology; new: no connection; setup: the rest.
   * nothing_shared: no ontology at all, for a person who may not create one.
   */
  private async computeState(user: RequestUser, can: (p: PermissionName) => boolean, span?: Span): Promise<StateFacts> {
    const ontologies = this.access.where(user, 'ontology');
    const [connectionCount, offeredCount, ontologyCount] = await Promise.all([
      this.prisma.dataConnection.count({ where: this.access.where(user, 'connection') }),
      this.prisma.ontology.count({ where: { status: 'ready', dataAgentEnabled: true, AND: [ontologies] } }),
      can(PERMISSIONS.ONTOLOGIES_WRITE) ? null : this.prisma.ontology.count({ where: { status: { not: 'deleting' }, AND: [ontologies] } }),
    ]);
    span?.setAttributes({ 'home.connections.count': connectionCount, 'home.offered_ontologies.count': offeredCount });
    const state: HomeState = offeredCount > 0 ? 'ready' : ontologyCount === 0 ? 'nothing_shared' : connectionCount === 0 ? 'new' : 'setup';
    return { state, connectionCount };
  }

  /**
   * Ready ontologies available in the Data Agent, most recently used by the
   * caller first, then those with data before those with business concepts
   * only, then by name; at most 20. Eight queries at most, whatever
   * the number of ontologies.
   */
  private async computeOntologies(user: RequestUser, span?: Span): Promise<HomeOntology[]> {
    const [offered, usage] = await Promise.all([
      this.prisma.ontology.findMany({
        where: { status: 'ready', dataAgentEnabled: true, AND: [this.access.where(user, 'ontology')] },
        select: { id: true, name: true, description: true, semanticModelId: true, sourceModelHash: true },
      }),
      this.prisma.dataChat.groupBy({
        by: ['ontologyId'],
        where: { ownerId: user.id, benchmarkId: null },
        _max: { updatedAt: true },
      }),
    ]);

    const lastUsed = new Map<string, number>();
    for (const u of usage) {
      if (u._max.updatedAt) lastUsed.set(u.ontologyId, new Date(u._max.updatedAt).getTime());
    }
    const top = [...offered]
      .sort((a, b) => (lastUsed.get(b.id) ?? -1) - (lastUsed.get(a.id) ?? -1) || Number(!a.semanticModelId) - Number(!b.semanticModelId) || a.name.localeCompare(b.name))
      .slice(0, HOME_MAX_ONTOLOGIES);
    span?.setAttributes({ 'home.offered_ontologies.count': offered.length, 'home.ontologies.count': top.length });
    if (top.length === 0) return [];

    const ids = top.map((o) => o.id);
    const modelIds = linkedModelIds(top);
    const [businessModels, concepts, verified, valueStats, models, valueIndexOn] = await Promise.all([
      this.prisma.ontologyBusinessModel.findMany({ where: { ontologyId: { in: ids } }, select: { ontologyId: true } }),
      this.prisma.ontologyConcept.groupBy({ by: ['ontologyId'], where: { ontologyId: { in: ids } }, _count: { _all: true } }),
      this.prisma.dataAgentVerifiedQuery.groupBy({
        by: ['ontologyId'],
        where: { ontologyId: { in: ids }, status: 'active' },
        _count: { _all: true },
      }),
      this.prisma.ontologyFieldValueStat.groupBy({
        by: ['ontologyId'],
        where: { ontologyId: { in: ids } },
        _max: { refreshedAt: true },
      }),
      this.prisma.semanticModel.findMany({
        where: { id: { in: modelIds } },
        select: { id: true, model: true, tableCount: true },
      }),
      this.valueIndexEnabled(),
    ]);

    const hasBusiness = new Set(businessModels.map((b) => b.ontologyId));
    const conceptCounts = new Map(concepts.map((c) => [c.ontologyId, c._count._all]));
    const verifiedCounts = new Map(verified.map((v) => [v.ontologyId, v._count._all]));
    const refreshed = new Map(valueStats.map((v) => [v.ontologyId, v._max.refreshedAt]));
    const modelById = new Map(models.map((m) => [m.id, m]));

    return top.map((o) => {
      const model = o.semanticModelId ? modelById.get(o.semanticModelId) : undefined;
      const refreshedAt = valueIndexOn ? refreshed.get(o.id) : null;
      return {
        id: o.id,
        name: o.name,
        description: o.description ?? null,
        conceptCount: hasBusiness.has(o.id) ? conceptCounts.get(o.id) ?? 0 : null,
        datasetCount: model?.tableCount ?? 0,
        verifiedAnswerCount: verifiedCounts.get(o.id) ?? 0,
        valuesRefreshedAt: refreshedAt ? new Date(refreshedAt).toISOString() : null,
        outOfDate: isOutOfDate(o.sourceModelHash, model ? model.model : undefined),
      };
    });
  }

  /** The caller's own chats, newest first, at most 5; never benchmark chats. */
  private async computeRecentChats(user: RequestUser, span?: Span): Promise<HomeRecentChat[]> {
    const chats = await this.prisma.dataChat.findMany({
      where: { ownerId: user.id, benchmarkId: null },
      orderBy: { updatedAt: 'desc' },
      take: HOME_MAX_RECENT_CHATS,
      select: {
        id: true,
        name: true,
        ontologyId: true,
        updatedAt: true,
        ontology: { select: { name: true, status: true, dataAgentEnabled: true } },
        // Status and metadata only: never the message text
        messages: {
          where: { role: 'assistant' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { status: true, metadata: true },
        },
      },
    });
    span?.setAttribute('home.recent_chats.count', chats.length);
    const levels = await this.access.levelsOf(user, 'ontology', [...new Set(chats.map((c) => c.ontologyId))]);
    return chats.map((c) => ({
      id: c.id,
      name: c.name,
      ontologyId: c.ontologyId,
      ontologyName: c.ontology?.name ?? '',
      ontologyAccess: ontologyAccessOf(levels.get(c.ontologyId), c.ontology),
      updatedAt: new Date(c.updatedAt).toISOString(),
      lastAnswer: deriveLastAnswer(c.messages?.[0] ?? null),
    }));
  }

  /**
   * Items the caller can fix, each kind only with its permission and `edit`
   * on the item; at most 5.
   * An ontology that needs treatment is shown to everyone who may open it.
   */
  private async computeAttention(user: RequestUser, can: (p: PermissionName) => boolean, span?: Span): Promise<HomeAttentionItem[]> {
    const reachable = this.access.where(user, 'ontology');
    const canLlm = can(PERMISSIONS.LLM_PROVIDERS_WRITE);
    const canRuns = can(PERMISSIONS.SEMANTIC_MODELS_GENERATE);
    const canOntologies = can(PERMISSIONS.ONTOLOGIES_WRITE);
    const canDoctor = can(PERMISSIONS.ONTOLOGIES_READ);

    const [answering, latestRuns, ontologies, drafts] = await Promise.all([
      canLlm ? this.availableModels.of(user) : Promise.resolve(null),
      canRuns
        ? this.prisma.semanticModelRun.findMany({
            where: {
              semanticModelId: { not: null },
              semanticModel: this.access.where(user, 'semantic_model'),
              createdAt: { gte: new Date(Date.now() - HOME_FAILED_RUN_WINDOW_MS) },
            },
            orderBy: { createdAt: 'desc' },
            distinct: ['semanticModelId'],
            select: {
              id: true,
              status: true,
              semanticModelId: true,
              completedAt: true,
              updatedAt: true,
              semanticModel: { select: { name: true } },
            },
          })
        : Promise.resolve(null),
      canOntologies || canDoctor
        ? this.prisma.ontology.findMany({
            where: { status: { not: 'deleting' }, AND: [reachable] },
            select: { id: true, name: true, status: true, sourceModelHash: true, semanticModelId: true, updatedAt: true },
          })
        : Promise.resolve(null),
      canOntologies
        ? this.prisma.ontologyConcept.groupBy({
            by: ['ontologyId'],
            where: { reviewStatus: 'draft', ontology: reachable },
            _count: { _all: true },
            _max: { updatedAt: true },
          })
        : Promise.resolve(null),
    ]);

    const [modelLevels, ontologyLevels] = await Promise.all([
      this.levels(user, 'semantic_model', (latestRuns ?? []).filter((r) => r.status === 'failed').map((r) => r.semanticModelId)),
      this.levels(user, 'ontology', canOntologies ? (ontologies ?? []).map((o) => o.id) : []),
    ]);
    const editable = (levels: Map<string, AccessLevel>, id: string) => {
      const level = levels.get(id);
      return !!level && reaches(level, 'edit');
    };

    const items: HomeAttentionItem[] = [];

    if (answering && !answering.available) {
      items.push({ kind: 'no_llm_provider', severity: 'error', entityId: null, entityName: null, at: null, count: null });
    }

    for (const run of latestRuns ?? []) {
      if (run.status !== 'failed' || !run.semanticModelId || !editable(modelLevels, run.semanticModelId)) continue;
      items.push({
        kind: 'semantic_model_run_failed',
        severity: 'error',
        entityId: run.semanticModelId,
        entityName: run.semanticModel?.name ?? null,
        at: iso(run.completedAt ?? run.updatedAt),
        count: null,
      });
    }

    const nameById = new Map((ontologies ?? []).map((o) => [o.id, o.name]));
    const readyIds = (ontologies ?? []).filter((o) => o.status === 'ready').map((o) => o.id);
    const needTreatment = canDoctor ? await this.doctor.needingTreatment(readyIds) : [];
    for (const { ontologyId, breaking, checkedAt } of needTreatment) {
      items.push({
        kind: 'ontology_needs_treatment',
        severity: 'error',
        entityId: ontologyId,
        entityName: nameById.get(ontologyId) ?? null,
        at: iso(checkedAt),
        count: breaking,
      });
    }

    if (ontologies && canOntologies) {
      const mine = ontologies.filter((o) => editable(ontologyLevels, o.id));
      for (const o of mine) {
        if (o.status === 'failed') {
          items.push({ kind: 'ontology_failed', severity: 'error', entityId: o.id, entityName: o.name, at: iso(o.updatedAt), count: null });
        }
      }

      // Out of date: one query for the models of the ready ontologies that recorded a hash.
      // Treating an ontology comes first, so one that needs it is shown once
      const shown = new Set(needTreatment.map((t) => t.ontologyId));
      const hashed = mine.filter((o) => o.status === 'ready' && !!o.sourceModelHash && !shown.has(o.id));
      if (hashed.length > 0) {
        const models = await this.prisma.semanticModel.findMany({
          where: { id: { in: linkedModelIds(hashed) } },
          select: { id: true, model: true, updatedAt: true },
        });
        const modelById = new Map(models.map((m) => [m.id, m]));
        for (const o of hashed) {
          const model = o.semanticModelId ? modelById.get(o.semanticModelId) : undefined;
          if (!model || !isOutOfDate(o.sourceModelHash, model.model)) continue;
          items.push({
            kind: 'ontology_out_of_date',
            severity: 'warning',
            entityId: o.id,
            entityName: o.name,
            at: iso(model.updatedAt),
            count: null,
          });
        }
      }

      for (const d of drafts ?? []) {
        const count = d._count._all;
        if (!count || !nameById.has(d.ontologyId) || !editable(ontologyLevels, d.ontologyId)) continue;
        items.push({
          kind: 'draft_concepts',
          severity: 'info',
          entityId: d.ontologyId,
          entityName: nameById.get(d.ontologyId) ?? null,
          at: iso(d._max.updatedAt),
          count,
        });
      }
    }

    items.sort(
      (a, b) =>
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        (b.at ? Date.parse(b.at) : 0) - (a.at ? Date.parse(a.at) : 0),
    );
    span?.setAttributes({ 'home.attention.total': items.length, 'home.attention.kinds': [...new Set(items.map((i) => i.kind))].join(',') });
    return items.slice(0, HOME_MAX_ATTENTION);
  }

  /** The caller's levels on these items; no query for none. */
  private async levels(user: RequestUser, type: AccessItemType, ids: readonly (string | null)[]): Promise<Map<string, AccessLevel>> {
    const known = ids.filter((id): id is string => !!id);
    return known.length > 0 ? this.access.levelsOf(user, type, known) : new Map();
  }

  /** Each count only with its read permission. */
  private async computeCounts(user: RequestUser, can: (p: PermissionName) => boolean, span?: Span): Promise<HomeCounts> {
    const [connections, semanticModels, ontologies, dataImports] = await Promise.all([
      can(PERMISSIONS.CONNECTIONS_READ) ? this.prisma.dataConnection.count({ where: this.access.where(user, 'connection') }) : Promise.resolve(null),
      can(PERMISSIONS.SEMANTIC_MODELS_READ) ? this.prisma.semanticModel.count({ where: { status: { not: 'deleting' }, AND: [this.access.where(user, 'semantic_model')] } }) : Promise.resolve(null),
      can(PERMISSIONS.ONTOLOGIES_READ) ? this.prisma.ontology.count({ where: { status: { not: 'deleting' }, AND: [this.access.where(user, 'ontology')] } }) : Promise.resolve(null),
      can(PERMISSIONS.DATA_IMPORTS_READ) ? this.prisma.dataImport.count({ where: importsOf(user) }) : Promise.resolve(null),
    ]);
    span?.setAttributes({
      'home.counts.connections': connections ?? -1,
      'home.counts.semantic_models': semanticModels ?? -1,
      'home.counts.ontologies': ontologies ?? -1,
      'home.counts.data_imports': dataImports ?? -1,
    });
    return { connections, semanticModels, ontologies, dataImports };
  }

  /** The first-run block: current step, newest connection, newest run in progress. */
  private async computeSetup(facts: StateFacts, user: RequestUser, can: (p: PermissionName) => boolean, span?: Span): Promise<HomeSetup> {
    const models = this.access.where(user, 'semantic_model');
    // A run of a new model has no model to ask about yet: it is that of the person who started it
    const runs: Prisma.SemanticModelRunWhereInput = isAdministrator(user)
      ? {}
      : { OR: [{ semanticModel: models }, { semanticModelId: null, createdByUserId: user.id }] };
    const [readyModels, connection, run] = await Promise.all([
      this.prisma.semanticModel.count({ where: { status: 'ready', AND: [models] } }),
      can(PERMISSIONS.CONNECTIONS_READ)
        ? this.prisma.dataConnection.findFirst({ where: this.access.where(user, 'connection'), orderBy: { createdAt: 'desc' }, select: { id: true, name: true } })
        : Promise.resolve(null),
      can(PERMISSIONS.SEMANTIC_MODELS_READ)
        ? this.prisma.semanticModelRun.findFirst({
            where: { status: { in: [...ACTIVE_RUN_STATUSES] }, AND: [runs] },
            orderBy: { createdAt: 'desc' },
            select: { id: true, name: true, status: true, progress: true, semanticModel: { select: { name: true } } },
          })
        : Promise.resolve(null),
    ]);

    const step = facts.connectionCount === 0 ? 'connect' : readyModels === 0 ? 'model' : 'ontology';
    span?.setAttributes({ 'home.setup.step': step, 'home.setup.ready_models': readyModels, 'home.setup.has_run': !!run });

    const setupRun: HomeSetupRun | null = run
      ? {
          id: run.id,
          semanticModelName: run.semanticModel?.name ?? run.name ?? null,
          status: run.status as HomeSetupRun['status'],
          progress: progressOf(run.progress),
        }
      : null;

    return {
      step,
      connection: connection ? { id: connection.id, name: connection.name } : null,
      run: setupRun,
    };
  }

  // ─── Helpers ───

  /** `dataAgent.valueIndex.enabled`; on (the default) when the settings cannot be read. */
  private async valueIndexEnabled(): Promise<boolean> {
    try {
      const settings: any = await this.systemSettingsService.getSettings();
      return resolveDataAgentSettings(settings?.dataAgent).valueIndex.enabled;
    } catch (error) {
      this.logger.warn(`Could not read the value index setting, using the default: ${errorClass(error)}`);
      return resolveDataAgentSettings({}).valueIndex.enabled;
    }
  }

  /**
   * Run one section in its own child span. A throw is logged with ids and
   * the error class only (never its message, which could carry data).
   */
  private section<T>(userId: string, name: HomeSectionName, fn: (span: Span) => Promise<T>): Promise<Settled<T>> {
    return tracer.startActiveSpan(`home.summary.${name}`, { kind: SpanKind.INTERNAL }, async (span) => {
      const startedAt = Date.now();
      try {
        const value = await fn(span);
        span.setStatus({ code: SpanStatusCode.OK });
        return { ok: true as const, value };
      } catch (error) {
        const kind = errorClass(error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: kind });
        span.setAttribute('home.section.error_class', kind);
        this.logger.warn(`Home summary section ${name} failed for user ${userId}: ${kind}`);
        return { ok: false as const };
      } finally {
        span.setAttribute('home.section.duration_ms', Date.now() - startedAt);
        span.end();
      }
    });
  }
}

// ─── Pure helpers ───

function skipped<T>(): Promise<Settled<T | null>> {
  return Promise.resolve({ ok: true as const, value: null });
}

function valueOf<T>(result: Settled<T>, name: HomeSectionName, errors: HomeSectionName[]): T | null {
  if (result.ok) return result.value;
  errors.push(name);
  return null;
}

function errorClass(error: unknown): string {
  if (error instanceof Error) return error.constructor?.name || error.name || 'Error';
  return typeof error;
}

/** The semantic models of these ontologies; one without a semantic model has none (BF.1). */
function linkedModelIds(ontologies: { semanticModelId: string | null }[]): string[] {
  return [...new Set(ontologies.flatMap((o) => o.semanticModelId ?? []))];
}

function iso(value: Date | string | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

export { isOutOfDate };

/**
 * Counts of a semantic model run's stored progress (`completedTables`,
 * `totalTables`); null when it holds none. Never a percentage.
 */
export function progressOf(progress: unknown): { done: number; total: number } | null {
  if (!progress || typeof progress !== 'object') return null;
  const p = progress as Record<string, unknown>;
  const done = p.completedTables;
  const total = p.totalTables;
  if (typeof done !== 'number' || typeof total !== 'number' || !Number.isFinite(done) || !Number.isFinite(total) || total <= 0) {
    return null;
  }
  return { done: Math.max(0, Math.min(done, total)), total };
}

/** The ontology of the caller's most recently updated chat if still offered, else the first offered. */
export function pickDefaultOntology(
  ontologies: Array<{ id: string }> | null,
  recentChats: Array<{ ontologyId: string }> | null,
): string | null {
  if (!ontologies || ontologies.length === 0) return null;
  const latest = recentChats?.[0]?.ontologyId;
  if (latest && ontologies.some((o) => o.id === latest)) return latest;
  return ontologies[0].id;
}
