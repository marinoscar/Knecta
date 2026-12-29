import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { abandoned } from '../../common/jobs/job-claim';
import { JobRecorder, rowHooks } from '../../common/jobs/job-recorder';
import { JobRunner } from '../../common/jobs/job-runner';
import { JOB_STARTER_SELECT } from '../../common/jobs/job-steps';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { errorKind } from '../../common/utils/error-kind';
import { WriteRefusedError } from '../../common/utils/write-refused-error';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { profileSyntax } from '../../discovery/table-profile-sql';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import {
  resolveDataAgentSettings,
  resolveSemanticModelSettings,
  ValueIndexSettings,
} from '../../common/schemas/settings.schema';
import {
  type PreparedRelation,
  type RelationSession,
  prepareDatasetRelation,
  quoteColumn,
  INPUT_TOO_LARGE,
  INPUT_TYPE_NOT_SUPPORTED,
  relationFailureCode,
  withDatasetRelation,
} from '../../semantic-models/sources/dataset-relation-session';
import { applyCardinality, looksNonText, selectFieldCandidates } from './field-selection';
import { MAX_VALUE_LENGTH, normalizeValue, questionPhrases } from './normalize';
import { toTimeRange, type TimeRange } from './time-range';
import type {
  FieldValueList,
  SkippedField,
  ValueFieldCandidate,
  ValueIndexStatus,
  ValueMatch,
  ValueMatchType,
} from './value-index.types';
import { assertNotDeleting, isOntologyDeleting, lockUnlessDeleting } from '../deletion/deletion-guard';
import { assertHasSemanticModel } from '../no-semantic-model';
import {
  cancelValueRefreshes,
  INDEX_FIELDS,
  interruptedRefresh,
  REFRESH_STEPS,
  toRefreshRow,
  VALUE_INDEX_REFRESHING,
  VALUE_REFRESH,
  type RefreshState,
} from './value-refresh';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { connectionOfDataset } from '../../semantic-models/sources/run-sources';
import { MODEL_SOURCES_INCLUDE, toModelSources, type ModelSource } from '../../semantic-models/sources/source-rows';

/** Fields with at most this many values are listed whole in the context pack. */
export const SMALL_FIELD_MAX_VALUES = 30;
/** Most value matches returned for one question. */
export const MAX_VALUE_MATCHES = 25;
/** Prefix and trigram matches kept per phrase. */
export const FUZZY_MATCHES_PER_PHRASE = 3;
/** Shortest phrase (characters) tried as a prefix or trigram match. */
export const MIN_FUZZY_PHRASE_LENGTH = 4;
/** Lowest pg_trgm similarity accepted. */
export const TRIGRAM_THRESHOLD = 0.5;
const INSERT_CHUNK = 1000;
/** One field's values: a few inserts of `INSERT_CHUNK` rows. */
const WRITE_TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 };
const MATCH_TYPE_ORDER: Record<ValueMatchType, number> = { exact: 0, prefix: 1, trigram: 2 };

/** A refresh this process holds: its progress, and the proof that it may go on. */
type RefreshJob = JobRecorder<RefreshState>;

/** A field to read, and the connection it is read on. */
interface LocatedCandidate {
  candidate: ValueFieldCandidate;
  connectionId: string;
}

/** What a build did. Counts only. */
export interface ValueIndexBuildResult {
  fieldsIndexed: number;
  fieldsSkipped: number;
  valuesStored: number;
  /** #854: time fields whose range was read (a column without a date included), and those where it could not be. */
  rangesRead: number;
  rangesFailed: number;
}

/** A dated range as stored (#854): null for a field that has none, or whose read failed. */
type StoredRange = TimeRange & { refreshedAt: Date };

/** Records that a candidate is not read, with the reason. */
type MissField = (candidate: ValueFieldCandidate, reason: SkippedField['reason']) => void;

/** The fields of one query dataset, read through its query in one read-only session. */
interface QueryDatasetFields {
  dataset: string;
  relation: PreparedRelation;
  candidates: ValueFieldCandidate[];
}

interface MatchRow {
  phrase: string;
  dataset_name: string;
  field_name: string;
  value: string;
  similarity?: number | null;
}

/**
 * The value index (DA2.14, epic #108 finding F13): distinct values of
 * low-cardinality text columns, so a filter term such as "California" becomes
 * the literal the column stores (`CA`).
 *
 * Build: a background job after ontology create and rebuild, or on demand. It
 * reads the warehouse only through `DiscoveryService` (read-only path); a
 * field that fails is recorded and the rest go on. A model with several
 * sources is read source by source: one that cannot be opened marks its fields
 * and the others are indexed (#648). The fields of a query dataset are read
 * through its query, in a read-only session of its own and behind the
 * read-only validator; a stored query that no longer passes the rules of a
 * dataset query is skipped with a reason and reaches no warehouse (#673).
 * Its progress and outcome are a row of `ontology_value_refreshes` (#825).
 * A time field stores no value, but the earliest and latest date it covers
 * (#854), read on the same path and under the same deny patterns.
 * Matching at question time
 * (`matchQuestion`, `fieldValueLists`) is plain SQL, no LLM.
 *
 * Values are warehouse data: they are never logged (counts only) and never
 * audited.
 */
@Injectable()
export class ValueIndexService {
  private readonly logger = new Logger(ValueIndexService.name);
  private readonly jobs: JobRunner;
  private trigramAvailable: Promise<boolean> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discoveryService: DiscoveryService,
    @Optional() private readonly systemSettingsService?: SystemSettingsService,
    @Optional() host?: HttpAdapterHost,
    @Optional() jobs?: JobRunner,
  ) {
    this.jobs = jobs ?? new JobRunner(host);
    this.jobs.register({
      name: VALUE_REFRESH,
      noun: 'value index refreshes',
      findAbandoned: async () => {
        const rows = await this.prisma.ontologyValueRefresh.findMany({ where: abandoned(), select: { ontologyId: true, steps: true } });
        return (rows ?? []).map(({ ontologyId, steps }) => ({ id: ontologyId, steps }));
      },
      onAbandoned: 'interrupt',
      recover: async ({ id, steps }) => {
        const { count } = await this.prisma.ontologyValueRefresh.updateMany({
          where: { ontologyId: id, ...abandoned() },
          data: interruptedRefresh(steps),
        });
        return count > 0;
      },
      release: (claims) =>
        this.prisma.ontologyValueRefresh.updateMany({
          where: { status: 'running', claimToken: { in: claims.map(({ token }) => token) } },
          data: { claimToken: null },
        }),
      errorCode: (error) => (codeOf(error) === 'MODEL_SOURCE_MISSING' ? 'model_source_missing' : 'internal'),
      mine: { permission: PERMISSIONS.ONTOLOGIES_READ, listMine: (query) => this.mine(query) },
    });
  }

  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.ontologyValueRefresh.findMany({
      where: { startedByUserId: userId, OR: [{ status: 'running' }, { finishedAt: { gte: since } }] },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: {
        ontologyId: true,
        status: true,
        steps: true,
        errorCode: true,
        startedAt: true,
        finishedAt: true,
        updatedAt: true,
        startedByUser: JOB_STARTER_SELECT,
        ontology: { select: { name: true, status: true } },
      },
    });
    const enabled = rows.length > 0 && (await this.getSettings()).enabled;
    return rows.map(({ ontologyId: id, ontology, ...row }) => ({
      id,
      subject: { kind: 'ontology', id, name: ontology.name },
      progress: REFRESH_STEPS.view({ ...row, kind: VALUE_REFRESH }, { retry: enabled && ontology.status === 'ready' }),
      href: `/ontologies/${id}`,
    }));
  }

  /** Current value index settings (defaults when they cannot be read). */
  async getSettings(): Promise<ValueIndexSettings> {
    if (this.systemSettingsService) {
      try {
        const settings: any = await this.systemSettingsService.getSettings();
        return resolveDataAgentSettings(settings?.dataAgent).valueIndex;
      } catch (error) {
        this.logger.warn(`Could not read value index settings, using defaults: ${errorText(error)}`);
      }
    }
    return resolveDataAgentSettings({}).valueIndex;
  }

  /** True while this process refreshes the values of the ontology. */
  isRunning(ontologyId: string): boolean {
    return this.jobs.held(VALUE_REFRESH).has(ontologyId);
  }

  /**
   * `POST /api/ontologies/:id/values/refresh`: start a refresh in the
   * background and return the status. 400 when the index is off or the
   * ontology is not ready, 409 `VALUE_INDEX_REFRESHING` when one already runs,
   * 409 `ONTOLOGY_NO_SEMANTIC_MODEL` when there is no data to read.
   */
  async refresh(ontologyId: string, userId?: string): Promise<ValueIndexStatus> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId } });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    assertNotDeleting(ontology);
    assertHasSemanticModel(ontology);
    if (ontology.status !== 'ready') throw new BadRequestException('Ontology must be in ready status');
    const settings = await this.getSettings();
    if (!settings.enabled) throw new BadRequestException('The value index is switched off (dataAgent.valueIndex.enabled)');
    if (!(await this.start(ontologyId, userId))) {
      throw new ConflictException({
        code: VALUE_INDEX_REFRESHING,
        message: 'The value index of this ontology is already being refreshed',
      });
    }
    return this.getStatus(ontologyId);
  }

  /**
   * Start a refresh in the background after ontology create or rebuild: a job
   * of its own, because that build has ended. Does nothing when the index is
   * off or a refresh already runs; never throws.
   */
  async scheduleRefresh(ontologyId: string): Promise<void> {
    try {
      if ((await this.getSettings()).enabled) await this.start(ontologyId);
    } catch (error) {
      this.logger.warn(`Could not start the value index refresh of ontology ${ontologyId} (${errorKind(error)})`);
    }
  }

  /** Ends the refresh of an ontology that is being deleted, also when another API process runs it. */
  async stop(ontologyId: string): Promise<void> {
    await cancelValueRefreshes(this.prisma, ontologyId);
  }

  /** Claims the ontology's row and refreshes in the background; false while another refresh runs, in any process. */
  private async start(ontologyId: string, userId?: string): Promise<boolean> {
    const token = randomUUID();
    const state: RefreshState = { status: 'running', steps: REFRESH_STEPS.initial() };
    const since = new Date();
    const data = {
      ...toRefreshRow(state),
      errorCode: null,
      fieldsIndexed: null,
      fieldsSkipped: null,
      valuesStored: null,
      claimToken: token,
      startedByUserId: userId ?? null,
      startedAt: since,
      finishedAt: null,
    };
    const claimed = await this.prisma.$transaction(async (tx) => {
      await lockUnlessDeleting(tx, ontologyId);
      const replaced = await tx.ontologyValueRefresh.updateMany({
        where: { ontologyId, OR: [{ status: { not: 'running' } }, abandoned()] },
        data,
      });
      if (replaced.count > 0) return true;
      const created = await tx.ontologyValueRefresh.createMany({ data: { ontologyId, ...data }, skipDuplicates: true });
      return created.count > 0;
    });
    if (!claimed) return false;

    const job: RefreshJob = new JobRecorder({ id: ontologyId, token, since }, state, {
      ...rowHooks<RefreshState, ReturnType<typeof toRefreshRow>>({
        prisma: this.prisma,
        token,
        toRow: toRefreshRow,
        update: (db, where, change) => db.ontologyValueRefresh.updateMany({ where: { ontologyId, ...where }, data: change }),
      }),
      onWriteError: (error) =>
        this.logger.warn(`Could not record the value index refresh of ontology ${ontologyId} (${errorKind(error)})`),
    });
    this.jobs.start(VALUE_REFRESH, job, async () => {
      await job.stepStarted(INDEX_FIELDS);
      try {
        const { fieldsIndexed, fieldsSkipped, valuesStored } = await this.build(ontologyId, job);
        await job.stepEnded(INDEX_FIELDS, 'done');
        // The row has these three counts only; those of the date ranges are in the log
        await job.end('completed', { set: { fieldsIndexed, fieldsSkipped, valuesStored } });
      } catch (error) {
        if (!isOntologyDeleting(error)) throw error;
        await job.end('cancelled');
      }
    });
    return true;
  }

  /**
   * Build the index of one ontology (awaitable; `refresh` runs it in the
   * background with `job`). Returns the number of indexed fields and stored values.
   */
  async build(ontologyId: string, job?: RefreshJob): Promise<ValueIndexBuildResult> {
    const runStart = new Date();

    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      include: { semanticModel: { select: { model: true, sources: MODEL_SOURCES_INCLUDE } } },
    });
    if (!ontology?.semanticModel) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    assertNotDeleting(ontology);

    const settings = await this.getSettings();
    if (!settings.enabled) {
      await job?.end('cancelled');
      return { fieldsIndexed: 0, fieldsSkipped: 0, valuesStored: 0, rangesRead: 0, rangesFailed: 0 };
    }

    const { model } = ontology.semanticModel;
    const sources = toModelSources(ontology.semanticModel.sources);
    if (sources.length === 0) {
      throw new ConflictException({ code: 'MODEL_SOURCE_MISSING', message: 'The semantic model has no connection to read from' });
    }
    const { candidates: textFields, skipped, timeFields } = selectFieldCandidates(model, sources[0].databaseName ?? '', settings);
    // Time fields (#854) come on top of the text fields, with the same cap of their own
    const found = [...textFields, ...timeFields.slice(0, settings.maxFieldsPerOntology)];
    const rangesOverCap = timeFields.length - Math.min(timeFields.length, settings.maxFieldsPerOntology);
    const ranges = new Map<string, StoredRange>();
    let rangesFailed = 0;
    // A time field keeps its own skip reason: only its range is missing
    const miss: MissField = (candidate, reason) => {
      if (candidate.rangeOnly) rangesFailed++;
      else skipped.push({ dataset: candidate.dataset, field: candidate.field, reason });
    };
    const addRange = (candidate: ValueFieldCandidate, min: unknown, max: unknown) => {
      const range = toTimeRange(min, max);
      if (range) ranges.set(fieldKey(candidate), { ...range, refreshedAt: new Date() });
      else {
        rangesFailed++;
        this.logger.warn(`Value index: ${candidate.dataset}.${candidate.field} of ontology ${ontologyId} has no readable date range (not ISO dates)`);
      }
    };
    const candidates = await this.locate(found.filter((c) => !c.query), model, sources, miss);
    // Query datasets: the rules first, in code; a refused query is skipped and nothing connects
    const queryFields = this.prepareQueryDatasets(found.filter((c) => c.query), model, sources, miss);
    const queryTimeoutMs = (await this.queryTimeoutSeconds()) * 1000;
    const relations = new Map(queryFields.map((q) => [q.dataset, q.relation]));
    // Counted once. Counting the values of a text field and reading them is half of it each;
    // one that is not read is done when all are counted, because the cap needs every count.
    // A time field is read once, which is both halves of it.
    const total = candidates.length + queryFields.reduce((n, q) => n + q.candidates.length, 0);
    let halves = 0;
    const advance = (by: number) => {
      halves += by;
      job?.advance(INDEX_FIELDS, Math.floor(halves / 2));
    };
    const seen = (candidate: ValueFieldCandidate) => advance(candidate.rangeOnly ? 2 : 1);
    job?.advance(INDEX_FIELDS, 0, total);

    // ── Count the text candidates' distinct values, read the range of the time fields ──
    const connections = new Map(candidates.map((c) => [c.candidate, c.connectionId]));
    const counted: Array<{ candidate: ValueFieldCandidate; distinctCount: number }> = [];
    for (const { candidate, connectionId } of candidates) {
      await job?.prove();
      try {
        const stats = await this.discoveryService.getColumnStats(
          connectionId, candidate.database, candidate.schema, candidate.table, candidate.column,
        );
        if (candidate.rangeOnly) addRange(candidate, stats.data.min, stats.data.max);
        else counted.push({ candidate, distinctCount: Number(stats.data.distinctCount) });
      } catch (error) {
        miss(candidate, 'stats_failed');
        this.logger.warn(`Value index: could not ${readVerb(candidate)} ${candidate.dataset}.${candidate.field} of ontology ${ontologyId} (${errorName(error)})`);
      }
      seen(candidate);
    }
    for (const { dataset, relation, candidates: fields } of queryFields) {
      await job?.prove();
      const done = new Set<ValueFieldCandidate>();
      try {
        await withDatasetRelation(this.discoveryService, relation, { statementTimeoutMs: queryTimeoutMs }, async (session) => {
          for (const candidate of fields) {
            try {
              if (candidate.rangeOnly) addRange(candidate, ...(await minMax(session, candidate.column)));
              else counted.push({ candidate, distinctCount: await countDistinct(session, candidate.column) });
            } catch (error) {
              miss(candidate, 'stats_failed');
              this.logger.warn(
                `Value index: could not ${readVerb(candidate)} ${dataset}.${candidate.field} of ontology ${ontologyId} (${relationFailureCode(error)})`,
              );
            }
            done.add(candidate);
            seen(candidate);
          }
        });
      } catch (error) {
        // The session did not open: none of its fields was read
        // (#676: or a table of a query over several sources is over the row cap)
        const code = relationFailureCode(error, true);
        const reason = code === INPUT_TOO_LARGE ? INPUT_TOO_LARGE : code === INPUT_TYPE_NOT_SUPPORTED ? INPUT_TYPE_NOT_SUPPORTED : 'source_unavailable';
        for (const candidate of fields.filter((c) => !done.has(c))) {
          miss(candidate, reason);
          seen(candidate);
        }
        this.logger.warn(`Value index: query dataset ${dataset} of ontology ${ontologyId} could not be read (${relationFailureCode(error, true)})`);
      }
    }

    const { selected, skipped: cardinalitySkipped } = applyCardinality(counted, settings);
    skipped.push(...cardinalitySkipped);
    advance(2 * total - selected.length - halves);

    // ── Read and store the values of the selected fields ──
    let fieldsIndexed = 0;
    let valuesStored = 0;
    const result = (): ValueIndexBuildResult => ({ fieldsIndexed, fieldsSkipped: skipped.length, valuesStored, rangesRead: ranges.size, rangesFailed });
    const switchedOff = async (): Promise<boolean> => {
      if ((await this.getSettings()).enabled) return false;
      this.logger.log(`Value index switched off during the build of ontology ${ontologyId}: stopped`);
      await job?.end('cancelled');
      return true;
    };
    for (const { candidate, distinctCount } of selected) {
      await job?.prove();
      if (await switchedOff()) return result();
      try {
        const limit = settings.maxValuesPerField + 1;
        const raw = candidate.query
          ? await withDatasetRelation(this.discoveryService, relations.get(candidate.dataset)!, { statementTimeoutMs: queryTimeoutMs }, (session) =>
              distinctValues(session, candidate.column, limit),
            )
          : await this.discoveryService.getDistinctColumnValues(
              connections.get(candidate)!, candidate.database, candidate.schema, candidate.table, candidate.column,
              undefined, limit, null,
            );
        const values = [...new Set(raw.filter((v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_VALUE_LENGTH))];
        if (raw.length > settings.maxValuesPerField) {
          skipped.push({ dataset: candidate.dataset, field: candidate.field, distinctCount, reason: 'too_many_values' });
          await this.writeStat(ontologyId, { dataset: candidate.dataset, field: candidate.field, distinctCount, reason: 'too_many_values' }, runStart, job);
        } else if (!candidate.typeKnown && looksNonText(values)) {
          skipped.push({ dataset: candidate.dataset, field: candidate.field, distinctCount, reason: 'not_text' });
          await this.writeStat(ontologyId, { dataset: candidate.dataset, field: candidate.field, distinctCount, reason: 'not_text' }, runStart, job);
        } else if (values.length === 0) {
          skipped.push({ dataset: candidate.dataset, field: candidate.field, distinctCount, reason: 'no_values' });
          await this.writeStat(ontologyId, { dataset: candidate.dataset, field: candidate.field, distinctCount, reason: 'no_values' }, runStart, job);
        } else {
          await this.writeField(ontologyId, candidate, values, distinctCount, runStart, job);
          fieldsIndexed++;
          valuesStored += values.length;
        }
      } catch (error) {
        if (isOntologyDeleting(error) || error instanceof WriteRefusedError) throw error;
        skipped.push({ dataset: candidate.dataset, field: candidate.field, distinctCount, reason: 'values_failed' });
        await this.writeStat(ontologyId, { dataset: candidate.dataset, field: candidate.field, distinctCount, reason: 'values_failed' }, runStart, job);
        this.logger.warn(`Value index: could not read values of ${candidate.dataset}.${candidate.field} of ontology ${ontologyId} (${errorName(error)})`);
      }
      advance(1);
    }

    // ── Record skipped fields, drop what this run did not refresh ──
    const written = new Set(selected.map((s) => fieldKey(s.candidate)));
    for (const s of skipped) {
      if (written.has(fieldKey(s))) continue;
      const range = ranges.get(fieldKey(s));
      if (range) {
        await job?.prove();
        // Dates are warehouse values: none is stored once the index is off
        if (await switchedOff()) return result();
      }
      await this.writeStat(ontologyId, s, runStart, job, range);
    }
    await job?.prove();
    await this.prisma.$transaction([
      this.prisma.ontologyFieldValue.deleteMany({ where: { ontologyId, createdAt: { lt: runStart } } }),
      this.prisma.ontologyFieldValueStat.deleteMany({ where: { ontologyId, refreshedAt: { lt: runStart } } }),
    ]);

    this.logger.log(
      `Value index of ontology ${ontologyId}: ${fieldsIndexed} fields indexed, ${skipped.length} skipped, ${valuesStored} values stored, ` +
        `date ranges: ${ranges.size} read, ${rangesFailed} failed${rangesOverCap > 0 ? `, ${rangesOverCap} over the field cap` : ''}, ` +
        `in ${Date.now() - runStart.getTime()} ms`,
    );
    return result();
  }

  /**
   * Where each field is read. With one source that is its connection, and
   * nothing is tried first. With several, each connection is opened once: the
   * fields of one that does not answer are skipped instead of failing one by
   * one, and so are those of a dataset whose source the model does not tell.
   */
  private async locate(
    candidates: readonly ValueFieldCandidate[],
    model: unknown,
    sources: readonly ModelSource[],
    miss: MissField,
  ): Promise<LocatedCandidate[]> {
    if (sources.length === 1) return candidates.map((candidate) => ({ candidate, connectionId: sources[0].connectionId }));
    const datasets = new Map((definitionOf(model)?.datasets ?? []).map((d: { name: string }) => [d.name, d] as const));
    const opened = new Map<string, boolean>();
    const out: LocatedCandidate[] = [];
    for (const candidate of candidates) {
      const at = connectionOfDataset(datasets.get(candidate.dataset), sources);
      if (!at) {
        miss(candidate, 'source_unresolved');
        continue;
      }
      const key = JSON.stringify([at.connectionId, at.database]);
      if (!opened.has(key)) opened.set(key, await this.canOpen(at.connectionId, at.database));
      if (opened.get(key)) out.push({ candidate: { ...candidate, database: at.database }, connectionId: at.connectionId });
      else miss(candidate, 'source_unavailable');
    }
    return out;
  }

  /**
   * The query datasets among the candidates, each checked against the rules of
   * a dataset query, in code. One that is refused has its fields skipped with
   * the reason; no connection is opened for it.
   */
  private prepareQueryDatasets(
    candidates: readonly ValueFieldCandidate[],
    model: unknown,
    sources: readonly ModelSource[],
    miss: MissField,
  ): QueryDatasetFields[] {
    const datasets: unknown[] = definitionOf(model)?.datasets ?? [];
    const out = new Map<string, QueryDatasetFields>();
    const refused = new Map<string, SkippedField['reason']>();
    for (const candidate of candidates) {
      const name = candidate.dataset;
      if (!out.has(name) && !refused.has(name)) {
        const relation = prepareDatasetRelation(datasets.find((d) => (d as { name?: unknown } | null)?.name === name), sources, { datasets, crossSource: true });
        if (relation.ok) out.set(name, { dataset: name, relation, candidates: [] });
        else {
          const reason =
            relation.reasonCode === 'source_unresolved'
              ? 'source_unresolved'
              : relation.reasonCode === 'query_not_read_only' || relation.reasonCode === 'query_table_not_in_model'
                ? 'query_not_read_only'
                : 'query_not_supported';
          refused.set(name, reason);
          this.logger.warn(`Value index: query dataset ${name} is not read (${relation.reasonCode})`);
        }
      }
      const reason = refused.get(name);
      if (reason) miss(candidate, reason);
      else out.get(name)!.candidates.push(candidate);
    }
    return [...out.values()];
  }

  /** `semanticModel.queryDatasets.testTimeoutSeconds`: the time limit of a statement over a query dataset. */
  private async queryTimeoutSeconds(): Promise<number> {
    try {
      const settings: any = await this.systemSettingsService?.getSettings();
      return resolveSemanticModelSettings(settings?.semanticModel).queryDatasets.testTimeoutSeconds;
    } catch {
      return resolveSemanticModelSettings(undefined).queryDatasets.testTimeoutSeconds;
    }
  }

  private async canOpen(connectionId: string, database: string): Promise<boolean> {
    try {
      return (await this.discoveryService.probeConnection(connectionId, database)).available;
    } catch (error) {
      this.logger.warn(`Value index: connection ${connectionId} could not be opened (${errorName(error)})`);
      return false;
    }
  }

  /** Replace one field's values and record its statistics. */
  private async writeField(
    ontologyId: string,
    candidate: ValueFieldCandidate,
    values: string[],
    distinctCount: number,
    runStart: Date,
    job?: RefreshJob,
  ): Promise<void> {
    const where = { ontologyId, datasetName: candidate.dataset, fieldName: candidate.field };
    const now = new Date(Math.max(Date.now(), runStart.getTime()));
    const rows = values.map((value) => ({ ...where, value, valueNormalized: normalizeValue(value), createdAt: now }));
    await this.prisma.$transaction(async (tx) => {
      await lockUnlessDeleting(tx, ontologyId);
      await job?.proveIn(tx);
      await tx.ontologyFieldValue.deleteMany({ where });
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        await tx.ontologyFieldValue.createMany({ data: rows.slice(i, i + INSERT_CHUNK), skipDuplicates: true });
      }
      await this.statUpsert(tx, ontologyId, { dataset: candidate.dataset, field: candidate.field, distinctCount }, true, null, now);
    }, WRITE_TX_OPTIONS);
  }

  /** Record a field that is not indexed (and remove any values it had), with the range of a time field (#854). */
  private async writeStat(ontologyId: string, skipped: SkippedField, runStart: Date, job?: RefreshJob, range?: StoredRange): Promise<void> {
    const now = new Date(Math.max(Date.now(), runStart.getTime()));
    await this.prisma.$transaction(async (tx) => {
      await lockUnlessDeleting(tx, ontologyId);
      await job?.proveIn(tx);
      await tx.ontologyFieldValue.deleteMany({ where: { ontologyId, datasetName: skipped.dataset, fieldName: skipped.field } });
      await this.statUpsert(tx, ontologyId, skipped, false, skipped.reason, now, range);
    }, WRITE_TX_OPTIONS);
  }

  private statUpsert(
    tx: Prisma.TransactionClient,
    ontologyId: string,
    f: { dataset: string; field: string; distinctCount?: number | null },
    indexed: boolean,
    reasonSkipped: string | null,
    refreshedAt: Date,
    range?: StoredRange,
  ) {
    const data = {
      distinctCount: Number.isFinite(f.distinctCount as number) ? (f.distinctCount as number) : null,
      indexed,
      reasonSkipped,
      refreshedAt,
      // Always written: a range this build did not read is not kept from an earlier one
      rangeMin: range?.min ?? null,
      rangeMax: range?.max ?? null,
      rangeRefreshedAt: range?.refreshedAt ?? null,
    };
    return tx.ontologyFieldValueStat.upsert({
      where: { ontologyId_datasetName_fieldName: { ontologyId, datasetName: f.dataset, fieldName: f.field } },
      create: { ontologyId, datasetName: f.dataset, fieldName: f.field, ...data },
      update: data,
    });
  }

  /** `GET /api/ontologies/:id/values`: state, progress and per-field outcome; never values. */
  async getStatus(ontologyId: string): Promise<ValueIndexStatus> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true, status: true } });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    const [settings, stats, valuesStored, row] = await Promise.all([
      this.getSettings(),
      this.prisma.ontologyFieldValueStat.findMany({
        where: { ontologyId },
        orderBy: [{ datasetName: 'asc' }, { fieldName: 'asc' }],
      }),
      this.prisma.ontologyFieldValue.count({ where: { ontologyId } }),
      this.prisma.ontologyValueRefresh.findUnique({ where: { ontologyId }, include: { startedByUser: JOB_STARTER_SELECT } }),
    ]);
    const refresh = REFRESH_STEPS.view(row && { ...row, kind: VALUE_REFRESH }, {
      retry: settings.enabled && ontology.status === 'ready',
    });
    const running = refresh?.status === 'running' ? refresh : null;
    const last = stats.reduce<Date | null>((max, s) => (!max || s.refreshedAt > max ? s.refreshedAt : max), null);
    return {
      ontologyId,
      enabled: settings.enabled,
      state: running ? 'running' : 'idle',
      progress: running && { fieldsDone: running.steps[0].done ?? 0, fieldsTotal: running.steps[0].total ?? 0, startedAt: running.startedAt },
      refresh,
      lastRefreshedAt: last ? last.toISOString() : null,
      fieldsIndexed: stats.filter((s) => s.indexed).length,
      fieldsSkipped: stats.filter((s) => !s.indexed).length,
      valuesStored,
      fields: stats.map((s) => ({
        dataset: s.datasetName,
        field: s.fieldName,
        indexed: s.indexed,
        distinctCount: s.distinctCount,
        reasonSkipped: s.reasonSkipped,
        refreshedAt: s.refreshedAt.toISOString(),
        hasRange: s.rangeMin != null,
        rangeRefreshedAt: s.rangeRefreshedAt?.toISOString() ?? null,
      })),
    };
  }

  // ─── question time ────────────────────────────────────────────────────────

  /**
   * Match the question's phrases (1–3 words, normalised) against the stored
   * values of the ontology: exact, then prefix, then trigram similarity when
   * pg_trgm is installed. Best first: match type, then longer phrases, then
   * similarity; one match per value; at most `MAX_VALUE_MATCHES`. Empty when
   * the index is off.
   */
  async matchQuestion(ontologyId: string, question: string, enabled?: boolean): Promise<ValueMatch[]> {
    if (enabled === undefined) enabled = (await this.getSettings()).enabled;
    if (!enabled) return [];
    const phrases = questionPhrases(question);
    if (phrases.length === 0) return [];

    const exact = await this.prisma.$queryRaw<MatchRow[]>(Prisma.sql`
      SELECT value_normalized AS phrase, dataset_name, field_name, value
      FROM ontology_field_values
      WHERE ontology_id = ${ontologyId}::uuid AND value_normalized = ANY(${phrases}::text[])
      ORDER BY dataset_name, field_name, value
      LIMIT 200`);
    const matched = new Set(exact.map((r) => r.phrase));
    const fuzzyPhrases = phrases.filter((p) => !matched.has(p) && p.length >= MIN_FUZZY_PHRASE_LENGTH);

    let prefix: MatchRow[] = [];
    if (fuzzyPhrases.length > 0) {
      prefix = await this.prisma.$queryRaw<MatchRow[]>(Prisma.sql`
        SELECT p.phrase, v.dataset_name, v.field_name, v.value
        FROM unnest(${fuzzyPhrases}::text[]) AS p(phrase)
        JOIN LATERAL (
          SELECT dataset_name, field_name, value
          FROM ontology_field_values
          WHERE ontology_id = ${ontologyId}::uuid AND value_normalized LIKE p.phrase || '%'
          ORDER BY length(value_normalized), value
          LIMIT ${FUZZY_MATCHES_PER_PHRASE}
        ) v ON true`);
    }

    let trigram: MatchRow[] = [];
    const prefixMatched = new Set(prefix.map((r) => r.phrase));
    const trigramPhrases = fuzzyPhrases.filter((p) => !prefixMatched.has(p));
    if (trigramPhrases.length > 0 && (await this.hasTrigram())) {
      trigram = await this.prisma.$queryRaw<MatchRow[]>(Prisma.sql`
        SELECT p.phrase, v.dataset_name, v.field_name, v.value, v.similarity
        FROM unnest(${trigramPhrases}::text[]) AS p(phrase)
        JOIN LATERAL (
          SELECT dataset_name, field_name, value, similarity(value_normalized, p.phrase)::float8 AS similarity
          FROM ontology_field_values
          WHERE ontology_id = ${ontologyId}::uuid AND similarity(value_normalized, p.phrase) >= ${TRIGRAM_THRESHOLD}
          ORDER BY similarity DESC, value
          LIMIT ${FUZZY_MATCHES_PER_PHRASE}
        ) v ON true`);
    }

    return rankMatches([
      ...exact.map((r) => toMatch(r, 'exact')),
      ...prefix.map((r) => toMatch(r, 'prefix')),
      ...trigram.map((r) => toMatch(r, 'trigram')),
    ]);
  }

  /**
   * Every stored value of the small indexed fields (at most `maxValues`
   * values) of the given datasets, for the context pack. Empty when the
   * index is off.
   */
  async fieldValueLists(
    ontologyId: string,
    datasets: string[],
    maxValues: number = SMALL_FIELD_MAX_VALUES,
    enabled?: boolean,
  ): Promise<FieldValueList[]> {
    if (datasets.length === 0) return [];
    if (enabled === undefined) enabled = (await this.getSettings()).enabled;
    if (!enabled) return [];
    const stats = await this.prisma.ontologyFieldValueStat.findMany({
      where: { ontologyId, indexed: true, datasetName: { in: datasets }, distinctCount: { lte: maxValues } },
      select: { datasetName: true, fieldName: true, distinctCount: true },
    });
    if (stats.length === 0) return [];
    const rows = await this.prisma.ontologyFieldValue.findMany({
      where: { ontologyId, OR: stats.map((s) => ({ datasetName: s.datasetName, fieldName: s.fieldName })) },
      select: { datasetName: true, fieldName: true, value: true },
      orderBy: [{ datasetName: 'asc' }, { fieldName: 'asc' }, { value: 'asc' }],
    });
    const byField = new Map<string, FieldValueList>();
    for (const s of stats) {
      byField.set(`${s.datasetName}\u0000${s.fieldName}`, {
        dataset: s.datasetName,
        field: s.fieldName,
        values: [],
        distinctCount: s.distinctCount ?? 0,
      });
    }
    for (const r of rows) byField.get(`${r.datasetName}\u0000${r.fieldName}`)?.values.push(r.value);
    const order = new Map(datasets.map((d, i) => [d, i]));
    return [...byField.values()]
      .filter((f) => f.values.length > 0 && f.values.length <= maxValues)
      .sort((a, b) => (order.get(a.dataset)! - order.get(b.dataset)!) || (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));
  }

  /** Whether pg_trgm is installed (checked once per process). */
  private hasTrigram(): Promise<boolean> {
    if (!this.trigramAvailable) {
      this.trigramAvailable = this.prisma
        .$queryRaw<Array<{ ok: boolean }>>(Prisma.sql`SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') AS ok`)
        .then((rows) => rows[0]?.ok === true)
        .catch(() => false);
    }
    return this.trigramAvailable;
  }
}

function fieldKey(f: { dataset: string; field: string }): string {
  return `${f.dataset}\u0000${f.field}`;
}

function readVerb(candidate: ValueFieldCandidate): string {
  return candidate.rangeOnly ? 'read the date range of' : 'count';
}

/** The error's class: a driver's text can quote a value, a query or a host. */
/** The body code of an error of the API. */
const codeOf = (error: unknown): unknown =>
  error instanceof HttpException ? (error.getResponse() as { code?: unknown } | null)?.code : undefined;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toMatch(r: MatchRow, matchType: ValueMatchType): ValueMatch {
  return {
    phrase: r.phrase,
    dataset: r.dataset_name,
    field: r.field_name,
    value: r.value,
    matchType,
    ...(matchType === 'trigram' && r.similarity != null ? { similarity: Math.round(Number(r.similarity) * 1000) / 1000 } : {}),
  };
}

/**
 * Order matches best first (exact, prefix, trigram; then more words in the
 * phrase; then similarity; then names) and keep one match per value.
 */
export function rankMatches(matches: ValueMatch[], limit: number = MAX_VALUE_MATCHES): ValueMatch[] {
  const words = (p: string) => p.split(' ').length;
  const sorted = [...matches].sort(
    (a, b) =>
      MATCH_TYPE_ORDER[a.matchType] - MATCH_TYPE_ORDER[b.matchType] ||
      words(b.phrase) - words(a.phrase) ||
      (b.similarity ?? 1) - (a.similarity ?? 1) ||
      cmp(a.dataset, b.dataset) ||
      cmp(a.field, b.field) ||
      cmp(a.value, b.value),
  );
  const seen = new Set<string>();
  const out: ValueMatch[] = [];
  for (const m of sorted) {
    const key = `${m.dataset}\u0000${m.field}\u0000${m.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
    if (out.length >= limit) break;
  }
  return out;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Distinct values of one column of a query dataset. A count: never a value. */
async function countDistinct(session: RelationSession, column: string): Promise<number> {
  const { dialect } = session;
  const result = await session.query(`SELECT COUNT(DISTINCT ${quoteColumn(column, dialect)}) AS ${quoteColumn('n', dialect)} FROM ${session.relation()}`, 1);
  return Number(result.rows[0]?.[0]);
}

/** Earliest and latest value of one column of a query dataset, as text (#854). Never logged. */
async function minMax(session: RelationSession, column: string): Promise<[unknown, unknown]> {
  const { dialect } = session;
  const { text } = profileSyntax(dialect);
  const q = quoteColumn(column, dialect);
  const result = await session.query(`SELECT ${text(`MIN(${q})`)} AS ${quoteColumn('min', dialect)}, ${text(`MAX(${q})`)} AS ${quoteColumn('max', dialect)} FROM ${session.relation()}`, 1);
  return [result.rows[0]?.[0], result.rows[0]?.[1]];
}

/** At most `limit` distinct values of one column of a query dataset, as text. Never logged. */
async function distinctValues(session: RelationSession, column: string, limit: number): Promise<string[]> {
  const { dialect } = session;
  const { text } = profileSyntax(dialect);
  const q = quoteColumn(column, dialect);
  const result = await session.query(
    `SELECT DISTINCT ${text(q)} AS ${quoteColumn('value', dialect)} FROM ${session.relation()} WHERE ${q} IS NOT NULL LIMIT ${Math.max(1, Math.floor(limit))}`,
    limit,
  );
  return result.rows.map((row) => row[0]).filter((v): v is string => typeof v === 'string');
}
