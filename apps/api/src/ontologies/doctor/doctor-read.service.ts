/**
 * Reads of the Ontology Doctor (OD.6, #574): the overview, the runs and their
 * findings. Nothing here writes. A verified query's question text is resolved
 * for the finding detail only; it is not stored in a finding and never logged.
 *
 * The latest completed run is read with the acknowledgements in force (OD.11,
 * #579): its findings carry them, and its verdict and counts leave those
 * findings out. Every other run is read as it was recorded.
 */
import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma, type OntologyDoctorFinding } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { AccessService } from '../../access/access.service';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import type { JobProgressView } from '../../common/jobs/job-steps';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { DoctorAcknowledgementService, type AcknowledgementsInForce } from './doctor-acknowledgement.service';
import { LIVE_RUN_STATUSES, type DoctorRunErrorCode, type DoctorRunStatus, type DoctorTrigger } from './doctor-run.types';
import { PROGRESS_STARTER, doctorProgressView } from './doctor-steps';
import type {
  Affects,
  DoctorEvidence,
  DoctorFinding,
  DoctorFindingCode,
  DoctorLayer,
  DoctorSeverity,
  DoctorSubject,
  DoctorTier,
  Treatment,
} from './doctor.types';
import { WHOLE_ONTOLOGY, type DoctorFindingsQuery } from './dto/doctor.dto';
import type { GrantConnection } from './grant-statements';
import { previousCompletedRunId } from './previous-run';
import { sourceKeyOf, withGrantRole } from './treatments';
import { DOCTOR_SEVERITIES, emptyCounts, judgeRun, type DoctorJudgement, type DoctorCounts, type DoctorLayerResult, type DoctorVerdict } from './verdict';
import { totalPagesOf } from '../../common/utils/paging';

export interface DoctorRunSummary {
  id: string;
  tier: DoctorTier;
  trigger: DoctorTrigger;
  status: DoctorRunStatus;
  verdict: DoctorVerdict | null;
  counts: DoctorCounts;
  layers: DoctorLayerResult[];
  errorCode: DoctorRunErrorCode | null;
  /** The person who started it, or `Schedule` without an id; null for any other automatic run and once the person was deleted. */
  startedBy: { id: string | null; name: string } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  affectedConcepts: number;
}

/** A run as the routes return it. */
export interface DoctorRunView extends DoctorRunSummary {
  /** Its steps, kept when it ends; null for a run recorded before runs kept them. */
  progress: JobProgressView | null;
}

/**
 * An element of the semantic model that an open breaking finding names, as its
 * subject or in what it affects (OD.17, #585). `column` is a source column.
 */
export interface BreakingSubject {
  kind: 'dataset' | 'field' | 'column' | 'relationship' | 'metric';
  /** The dataset, `dataset.field`, `dataset.column`, or the name of the relationship or metric. */
  name: string;
  /** Of a field or a column, and of a metric declared on a dataset. */
  dataset?: string;
  /** The field or column name. */
  field?: string;
  findingCode: DoctorFindingCode;
  /** What the finding is about; the element itself, or what the element depends on. */
  cause: { kind: DoctorSubject['kind']; name: string; dataset?: string; field?: string };
}

export interface OpenBreakingSubjects {
  runId: string;
  /** When the run ended (ISO 8601). */
  checkedAt: string;
  /** One entry per element, with the finding that explains it best. */
  subjects: BreakingSubject[];
}

export interface DoctorOverview {
  enabled: boolean;
  /** The latest completed run. */
  latest: DoctorRunView | null;
  /** The newest ended run, when it failed after `latest`. */
  previousFailure: { runId: string; tier: DoctorTier; errorCode: DoctorRunErrorCode | null; finishedAt: string | null } | null;
  live: {
    runId: string;
    tier: DoctorTier;
    trigger: DoctorTrigger;
    status: DoctorRunStatus;
    progress: JobProgressView | null;
    startedAt: string | null;
  } | null;
}

export interface FindingView extends DoctorFinding {
  /** How many findings are folded under this one. */
  foldedCount: number;
  /** The previous completed run does not have it. False without a previous run, and for a carried finding. */
  isNew: boolean;
}

export interface FindingPage {
  items: FindingView[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Of the whole run, whatever the filters. */
  counts: DoctorCounts;
  /**
   * The concepts of this page's `items`, never those of the whole run: a run can
   * touch thousands. Each count covers every page, under the severity, layer and
   * acknowledged filters; a finding of two concepts counts in both.
   */
  groups: { concept: string | null; domain: string | null; count: number }[];
}

export interface FindingDetail extends FindingView {
  folded: FindingView[];
  /** Domain of the first concept it belongs to. */
  domain: string | null;
  resolved: { verifiedQueries: { id: string; question: string }[]; concepts: { name: string; domain: string | null }[] };
}

/** An ontology whose latest check-up says it needs treatment. */
export interface OntologyNeedingTreatment {
  ontologyId: string;
  /** Open breaking findings: not folded, not acknowledged. At least one. */
  breaking: number;
  checkedAt: Date;
}

/** Who reads the findings: what a treatment may show depends on it. */
export interface FindingReader extends PersonActor {
  permissions: readonly string[];
}

const RUN_INCLUDE = { startedByUser: { select: { id: true, displayName: true, providerDisplayName: true, email: true } } } as const;
type RunRow = Prisma.OntologyDoctorRunGetPayload<{ include: typeof RUN_INCLUDE }>;

/** What the findings of one run are shown with. */
interface FindingContext {
  runId: string;
  /** The completed run before it, to tell what is new. */
  previousRunId: string | null;
  /** Empty for a run that is not the latest completed one. */
  acknowledgements: AcknowledgementsInForce;
}

const NONE_IN_FORCE: AcknowledgementsInForce = new Map();

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

function countsView(stored: Prisma.JsonValue): DoctorCounts {
  const counts = emptyCounts();
  const from = (stored ?? {}) as Partial<Record<string, number>>;
  for (const severity of DOCTOR_SEVERITIES) counts[severity] = from[severity] ?? 0;
  return counts;
}

/** What a verdict is worked out from. */
const JUDGED_COLUMNS = { fingerprint: true, severity: true, layer: true, concepts: true, causedBy: true } as const;

const judgedFinding = <T extends { severity: string; layer: string }>(row: T) => ({
  ...row,
  severity: row.severity as DoctorSeverity,
  layer: row.layer as DoctorLayer,
});

/** What the run stored, as it was when it completed. */
function storedJudgement(run: Pick<RunRow, 'counts' | 'layers' | 'verdict'>): Omit<DoctorJudgement, 'verdict'> & { verdict: DoctorVerdict | null } {
  return {
    verdict: run.verdict,
    counts: countsView(run.counts),
    layers: (run.layers ?? []) as unknown as DoctorLayerResult[],
    affectedConcepts: (run.counts as { affectedConcepts?: number } | null)?.affectedConcepts ?? 0,
  };
}

type JudgedRow = Pick<OntologyDoctorFinding, 'fingerprint' | 'severity' | 'layer' | 'concepts' | 'causedBy'>;

/** What the run stored, without the acknowledged ones of its `findings`: pass every finding. */
function judgementOf(run: Pick<RunRow, 'counts' | 'layers' | 'verdict'>, findings: JudgedRow[], acknowledgements: AcknowledgementsInForce) {
  const stored = storedJudgement(run);
  if (acknowledgements.size === 0) return stored;
  return judgeRun(stored.layers, findings.map(judgedFinding), (fingerprint) => acknowledgements.has(fingerprint));
}

function starterView(run: RunRow): DoctorRunSummary['startedBy'] {
  const user = run.startedByUser;
  if (user) return { id: user.id, name: user.displayName || user.providerDisplayName || user.email };
  return run.trigger === 'schedule' ? { id: null, name: 'Schedule' } : null;
}

function runView(run: RunRow, judgement = storedJudgement(run)): DoctorRunSummary {
  return {
    id: run.id,
    tier: run.tier,
    trigger: run.trigger,
    status: run.status,
    verdict: judgement.verdict,
    counts: judgement.counts,
    layers: judgement.layers,
    errorCode: run.errorCode as DoctorRunErrorCode | null,
    startedBy: starterView(run),
    createdAt: run.createdAt.toISOString(),
    startedAt: iso(run.startedAt),
    finishedAt: iso(run.finishedAt),
    durationMs: run.durationMs,
    affectedConcepts: judgement.affectedConcepts,
  };
}

const runWithProgress = (run: RunRow, judgement?: ReturnType<typeof storedJudgement>): DoctorRunView => ({
  ...runView(run, judgement),
  progress: doctorProgressView(run),
});

/**
 * The stored treatment as the reader may see it: a grant statement keeps its
 * role placeholder unless `connection` is given. Every findings route goes
 * through here.
 */
function treatmentView(stored: Prisma.JsonValue, connection: GrantConnection | null): Treatment {
  const treatment = stored as unknown as Treatment;
  return connection ? withGrantRole(treatment, connection) : treatment;
}

function findingView(row: OntologyDoctorFinding, acknowledgements: AcknowledgementsInForce, connection: GrantConnection | null): DoctorFinding {
  const acknowledged = acknowledgements.get(row.fingerprint);
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    code: row.code as DoctorFinding['code'],
    severity: row.severity as DoctorSeverity,
    layer: row.layer as DoctorLayer,
    subject: row.subject as unknown as DoctorFinding['subject'],
    concepts: row.concepts,
    affects: row.affects as unknown as DoctorFinding['affects'],
    evidence: row.evidence as DoctorFinding['evidence'],
    causedBy: row.causedBy,
    carriedFromRunId: row.carriedFromRunId,
    carriedFromCheckedAt: iso(row.carriedFromCheckedAt),
    treatment: treatmentView(row.treatment, connection),
    firstSeenAt: row.firstSeenAt.toISOString(),
    acknowledged: acknowledged ? { until: acknowledged.until.toISOString(), byUserId: acknowledged.byUserId } : null,
  };
}

type BreakingFindingRow = Pick<OntologyDoctorFinding, 'code' | 'subject' | 'affects' | 'evidence' | 'causedBy'>;

/** The change in the source comes before what it causes. */
const SOURCE_CHANGES: readonly string[] = ['table_removed', 'query_table_removed', 'column_removed', 'column_type_changed'];

function causeRank(row: BreakingFindingRow): number {
  const at = SOURCE_CHANGES.indexOf(row.code);
  return (row.causedBy ? 10 : 0) + (at === -1 ? SOURCE_CHANGES.length : at);
}

/**
 * What a query can need. A finding about anything else gives nothing: a concept,
 * a verified query (its dry run says nothing of a new query), or the ontology,
 * which is also the subject of the graph check and of what could not be examined.
 */
const NEEDED_KINDS: ReadonlySet<DoctorSubject['kind']> = new Set(['table', 'column', 'dataset', 'field', 'relationship', 'metric']);

/**
 * The elements that breaking findings name, each once. Of the full examination
 * these are a relationship whose proof joined no row and a metric whose formula
 * does not run, also when a quick check-up kept the finding.
 */
function breakingSubjects(rows: readonly BreakingFindingRow[]): BreakingSubject[] {
  const out = new Map<string, BreakingSubject>();
  const ordered = [...rows].sort((a, b) => causeRank(a) - causeRank(b));
  for (const row of ordered) {
    const subject = row.subject as unknown as DoctorSubject;
    const affects = row.affects as unknown as Partial<Affects>;
    const evidence = (row.evidence ?? {}) as DoctorEvidence;
    const findingCode = row.code as DoctorFindingCode;
    const { kind, dataset, field } = subject;
    if (!NEEDED_KINDS.has(kind)) continue;
    const cause: BreakingSubject['cause'] = { kind, name: subject.key, ...(dataset ? { dataset } : {}), ...(field ? { field } : {}) };
    const add = (element: Pick<BreakingSubject, 'kind' | 'name' | 'dataset' | 'field'>) => {
      const key = `${element.kind}\u0000${element.name.toLowerCase()}\u0000${element.kind === 'metric' ? (element.dataset ?? '').toLowerCase() : ''}`;
      if (!out.has(key)) out.set(key, { ...element, findingCode, cause });
    };
    const addMetric = (key: string) => {
      const at = key.indexOf('::');
      add(at < 0 ? { kind: 'metric', name: key } : { kind: 'metric', name: key.slice(at + 2), dataset: key.slice(0, at) });
    };

    // #675: the datasets whose query reads the table or the column that is gone
    if (Array.isArray(evidence.queryDatasets)) for (const name of new Set(evidence.queryDatasets)) add({ kind: 'dataset', name });
    if (kind === 'table') {
      // One finding per table, also when several datasets read it
      const listed = Array.isArray(evidence.datasets) ? evidence.datasets : [];
      for (const name of new Set([...(dataset ? [dataset] : []), ...listed])) add({ kind: 'dataset', name });
    } else if (kind === 'dataset') {
      add({ kind, name: subject.key });
    } else if ((kind === 'column' || kind === 'field') && dataset && field) {
      add({ kind, name: subject.key, dataset, field });
    } else if (kind === 'relationship') {
      add({ kind, name: subject.key });
    } else if (kind === 'metric') {
      addMetric(subject.key);
    }
    for (const ref of affects.fields ?? []) {
      // `dataset.field`; either name may hold a dot
      if (ref.key.endsWith(`.${ref.name}`)) {
        add({ kind: 'field', name: ref.key, dataset: ref.key.slice(0, -ref.name.length - 1), field: ref.name });
      }
    }
    for (const ref of affects.relationships ?? []) add({ kind: 'relationship', name: ref.key });
    for (const ref of affects.metrics ?? []) addMetric(ref.key);
  }
  return [...out.values()];
}

/** Sorts by severity, the worst first. */
const SEVERITY_RANK = Prisma.sql`array_position(${[...DOCTOR_SEVERITIES]}::text[], f.severity::text)`;

@Injectable()
export class DoctorReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly acknowledgements: DoctorAcknowledgementService,
    @Optional() private readonly access?: AccessService,
  ) {}

  async getOverview(ontologyId: string): Promise<DoctorOverview> {
    await this.requireOntology(ontologyId);
    const newest = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.OntologyDoctorRunOrderByWithRelationInput[];
    const [settings, latest, ended, live] = await Promise.all([
      this.systemSettings.getSettings(),
      this.prisma.ontologyDoctorRun.findFirst({ where: { ontologyId, status: 'completed' }, orderBy: newest, include: RUN_INCLUDE }),
      this.prisma.ontologyDoctorRun.findFirst({ where: { ontologyId, status: { notIn: [...LIVE_RUN_STATUSES] } }, orderBy: newest }),
      this.prisma.ontologyDoctorRun.findFirst({ where: { ontologyId, status: { in: [...LIVE_RUN_STATUSES] } }, orderBy: newest, include: PROGRESS_STARTER }),
    ]);
    return {
      enabled: settings.ontologyDoctor.enabled,
      latest: latest ? runWithProgress(latest, await this.judgementNow(latest, await this.acknowledgements.inForce(ontologyId))) : null,
      previousFailure:
        ended?.status === 'failed'
          ? { runId: ended.id, tier: ended.tier, errorCode: ended.errorCode as DoctorRunErrorCode | null, finishedAt: iso(ended.finishedAt) }
          : null,
      live: live
        ? { runId: live.id, tier: live.tier, trigger: live.trigger, status: live.status, progress: doctorProgressView(live), startedAt: iso(live.startedAt) }
        : null,
    };
  }

  /**
   * The elements that the open breaking findings of the latest completed run
   * name (OD.17, #585), acknowledged or not: a snoozed problem is still a
   * problem. Findings a quick check-up kept from the last full examination
   * count too. A degraded or inconclusive one never does. Null when no run has
   * completed. For the Data Agent: two narrow
   * reads, no access check (the caller has checked the ontology).
   */
  async openBreakingSubjects(ontologyId: string): Promise<OpenBreakingSubjects | null> {
    const run = await this.prisma.ontologyDoctorRun.findFirst({
      where: { ontologyId, status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, finishedAt: true },
    });
    if (!run) return null;
    const rows = await this.prisma.ontologyDoctorFinding.findMany({
      where: { runId: run.id, severity: 'breaking' },
      select: { code: true, subject: true, affects: true, evidence: true, causedBy: true },
      orderBy: { fingerprint: 'asc' },
    });
    return { runId: run.id, checkedAt: (run.finishedAt ?? run.createdAt).toISOString(), subjects: breakingSubjects(rows) };
  }

  /**
   * Which of these ontologies need treatment now: the latest completed run of
   * each, without the acknowledged findings. At most four queries, whatever
   * the number of ontologies. None while the Doctor is switched off: no
   * check-up can then show that the source was repaired.
   */
  async needingTreatment(ontologyIds: readonly string[]): Promise<OntologyNeedingTreatment[]> {
    if (ontologyIds.length === 0) return [];
    const latest = await this.prisma.$queryRaw<{ id: string; ontologyId: string; finishedAt: Date; verdict: DoctorVerdict; counts: Prisma.JsonValue }[]>(Prisma.sql`
      SELECT DISTINCT ON (r.ontology_id)
        r.id, r.ontology_id AS "ontologyId", COALESCE(r.finished_at, r.created_at) AS "finishedAt", r.verdict::text AS verdict, r.counts
      FROM ontology_doctor_runs r
      WHERE r.status = 'completed' AND r.ontology_id = ANY(${[...ontologyIds]}::uuid[])
      ORDER BY r.ontology_id, r.created_at DESC, r.id DESC`);
    // An acknowledgement only takes findings away, so no other run can need treatment now
    const candidates = latest.filter((run) => run.verdict === 'needs_treatment');
    if (candidates.length === 0 || !(await this.systemSettings.getSettings()).ontologyDoctor.enabled) return [];

    const inForce = await this.acknowledgements.inForceByOntology(candidates.map((run) => run.ontologyId));
    const acknowledgedRuns = candidates.filter((run) => inForce.has(run.ontologyId));
    // Only breaking findings make an ontology need treatment
    const rows =
      acknowledgedRuns.length > 0
        ? await this.prisma.ontologyDoctorFinding.findMany({
            where: { runId: { in: acknowledgedRuns.map((run) => run.id) }, severity: 'breaking' satisfies DoctorSeverity },
            select: { runId: true, ...JUDGED_COLUMNS },
          })
        : [];
    return candidates.flatMap((run) => {
      const acknowledged = inForce.get(run.ontologyId);
      const { breaking } = acknowledged
        ? judgeRun([], rows.filter((r) => r.runId === run.id).map(judgedFinding), (fingerprint) => acknowledged.has(fingerprint)).counts
        : countsView(run.counts);
      return breaking > 0 ? [{ ontologyId: run.ontologyId, breaking, checkedAt: run.finishedAt }] : [];
    });
  }

  async listRuns(ontologyId: string, { page, pageSize }: { page: number; pageSize: number }) {
    await this.requireOntology(ontologyId);
    const [rows, total] = await Promise.all([
      this.prisma.ontologyDoctorRun.findMany({
        where: { ontologyId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: RUN_INCLUDE,
      }),
      this.prisma.ontologyDoctorRun.count({ where: { ontologyId } }),
    ]);
    return { items: await this.runViews(ontologyId, rows), total, page, pageSize, totalPages: totalPagesOf(total, pageSize) };
  }

  async getRun(ontologyId: string, runId: string): Promise<DoctorRunView> {
    const run = await this.prisma.ontologyDoctorRun.findFirst({ where: { id: runId, ontologyId }, include: RUN_INCLUDE });
    if (!run) throw new NotFoundException(`Doctor run with ID ${runId} not found`);
    const [view] = await this.runViews(ontologyId, [run]);
    return view;
  }

  /** The findings that stand on their own, a page at a time. */
  async listFindings(ontologyId: string, runId: string, query: DoctorFindingsQuery, reader: FindingReader): Promise<FindingPage> {
    const { severity, layer, concept, acknowledged, page, pageSize } = query;
    const run = await this.requireRun(ontologyId, runId);
    const context = await this.contextOf(run);

    const conditions = [Prisma.sql`f.run_id = ${runId}::uuid`, Prisma.sql`f.caused_by IS NULL`];
    if (severity?.length) conditions.push(Prisma.sql`f.severity = ANY(${severity}::text[])`);
    if (layer) conditions.push(Prisma.sql`f.layer = ${layer}`);
    if (acknowledged !== undefined) {
      const isAcknowledged = Prisma.sql`f.fingerprint = ANY(${[...context.acknowledgements.keys()]}::text[])`;
      conditions.push(acknowledged ? isAcknowledged : Prisma.sql`NOT (${isAcknowledged})`);
    }
    const inGroups = Prisma.join(conditions, ' AND ');
    if (concept === WHOLE_ONTOLOGY) conditions.push(Prisma.sql`cardinality(f.concepts) = 0`);
    else if (concept !== undefined) conditions.push(Prisma.sql`${concept} = ANY(f.concepts)`);
    const listed = Prisma.join(conditions, ' AND ');

    const rows = await this.prisma.$queryRaw<{ id: string; concepts: string[] }[]>(Prisma.sql`
      SELECT f.id, f.concepts FROM ontology_doctor_findings f WHERE ${listed}
      ORDER BY ${SEVERITY_RANK}, f.concepts[1] NULLS LAST, f.subject->>'key', f.code, f.id
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
    const onPage = [...new Set(rows.flatMap((r) => r.concepts))];
    const wholeOnPage = rows.some((r) => r.concepts.length === 0);

    const [totals, groups] = await Promise.all([
      this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`SELECT count(*)::int AS total FROM ontology_doctor_findings f WHERE ${listed}`),
      this.prisma.$queryRaw<FindingPage['groups']>(Prisma.sql`
        SELECT g.concept, c.domain, g.count
        FROM (
          SELECT u.concept, count(*)::int AS count, min(${SEVERITY_RANK}) AS worst
          FROM ontology_doctor_findings f LEFT JOIN LATERAL unnest(f.concepts) AS u(concept) ON true
          WHERE ${inGroups} AND (u.concept = ANY(${onPage}::text[]) OR (u.concept IS NULL AND ${wholeOnPage}))
          GROUP BY u.concept
        ) g
        LEFT JOIN ontology_concepts c ON c.ontology_id = ${ontologyId}::uuid AND c.name = g.concept
        ORDER BY g.worst, g.concept NULLS LAST`),
    ]);
    const total = totals[0]?.total ?? 0;
    return {
      items: await this.findingsById(context, rows.map((r) => r.id), reader),
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
      counts: (await this.judgementNow(run, context.acknowledgements)).counts,
      groups,
    };
  }

  async getFinding(ontologyId: string, runId: string, findingId: string, reader: FindingReader): Promise<FindingDetail> {
    const context = await this.contextOf(await this.requireRun(ontologyId, runId));
    const [finding] = await this.findingsById(context, [findingId], reader);
    if (!finding) throw new NotFoundException(`Finding with ID ${findingId} not found`);
    const foldedIds = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT f.id FROM ontology_doctor_findings f
      WHERE f.run_id = ${runId}::uuid AND f.caused_by = ${finding.fingerprint}
      ORDER BY ${SEVERITY_RANK}, f.concepts[1] NULLS LAST, f.subject->>'key', f.code, f.id`);
    const folded = await this.findingsById(context, foldedIds.map((r) => r.id), reader);

    const subjects = [finding, ...folded].map((f) => f.subject);
    const queryIds = new Set([
      ...finding.affects.verifiedQueries.map((r) => r.key),
      ...subjects.filter((s) => s.kind === 'verified_query').map((s) => s.key),
    ]);
    const conceptNames = new Set([...finding.concepts, ...finding.affects.concepts.map((r) => r.key)]);
    const [verifiedQueries, concepts] = await Promise.all([
      this.prisma.dataAgentVerifiedQuery.findMany({
        where: { ontologyId, id: { in: [...queryIds] } },
        select: { id: true, question: true },
        orderBy: [{ question: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.ontologyConcept.findMany({
        where: { ontologyId, name: { in: [...conceptNames] } },
        select: { name: true, domain: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    const domain = concepts.find((c) => c.name === finding.concepts[0])?.domain ?? null;
    return { ...finding, folded, domain, resolved: { verifiedQueries, concepts } };
  }

  /** The latest completed run as it stands now, the others as recorded. */
  private async runViews(ontologyId: string, runs: RunRow[]): Promise<DoctorRunView[]> {
    const latestId = runs.some((run) => run.status === 'completed') ? await this.acknowledgements.latestCompletedRunId(ontologyId) : null;
    const latest = runs.find((run) => run.id === latestId);
    if (!latest) return runs.map((run) => runWithProgress(run));
    const judgement = await this.judgementNow(latest, await this.acknowledgements.inForce(ontologyId));
    return runs.map((run) => runWithProgress(run, run === latest ? judgement : undefined));
  }

  /** The stored result without the acknowledged findings. */
  private async judgementNow(run: Pick<RunRow, 'id' | 'counts' | 'layers' | 'verdict'>, acknowledgements: AcknowledgementsInForce) {
    if (acknowledgements.size === 0) return storedJudgement(run);
    const rows = await this.prisma.ontologyDoctorFinding.findMany({
      where: { runId: run.id },
      select: JUDGED_COLUMNS,
    });
    return judgementOf(run, rows, acknowledgements);
  }

  private async contextOf(run: Pick<RunRow, 'id' | 'ontologyId' | 'createdAt'>): Promise<FindingContext> {
    const [acknowledgements, previousRunId] = await Promise.all([this.acknowledgementsOf(run), previousCompletedRunId(this.prisma, run)]);
    return { runId: run.id, previousRunId, acknowledgements };
  }

  /** Those in force for the latest completed run; none for any other. */
  private async acknowledgementsOf(run: Pick<RunRow, 'id' | 'ontologyId'>): Promise<AcknowledgementsInForce> {
    const latestId = await this.acknowledgements.latestCompletedRunId(run.ontologyId);
    return run.id === latestId ? this.acknowledgements.inForce(run.ontologyId) : NONE_IN_FORCE;
  }

  /**
   * A run with all of its findings, folded ones included, for the export: the
   * same verdict, counts and acknowledgements as the page shows. No
   * connection is given: a file is shared, so a grant template stays as
   * stored, with the role placeholder, whoever downloads it.
   */
  async getRunWithFindings(ontologyId: string, runId: string): Promise<{ ontology: { id: string; name: string }; run: DoctorRunSummary; findings: DoctorFinding[] }> {
    const run = await this.prisma.ontologyDoctorRun.findFirst({
      where: { id: runId, ontologyId },
      include: { ...RUN_INCLUDE, ontology: { select: { id: true, name: true } }, findings: true },
    });
    if (!run) throw new NotFoundException(`Doctor run with ID ${runId} not found`);
    const { ontology, findings, ...row } = run;
    const acknowledgements = await this.acknowledgementsOf(row);
    return {
      ontology,
      run: runView(row, judgementOf(row, findings, acknowledgements)),
      findings: findings.map((f) => findingView(f, acknowledgements, null)),
    };
  }

  /** In the order of `ids`; an id of another run is left out. */
  private async findingsById({ runId, previousRunId, acknowledgements }: FindingContext, ids: string[], reader: FindingReader): Promise<FindingView[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.ontologyDoctorFinding.findMany({ where: { runId, id: { in: ids } } });
    const fingerprints = rows.map((r) => r.fingerprint);
    const [folded, before] = await Promise.all([
      this.prisma.ontologyDoctorFinding.groupBy({
        by: ['causedBy'],
        where: { runId, causedBy: { in: fingerprints } },
        _count: { _all: true },
      }),
      previousRunId
        ? this.prisma.ontologyDoctorFinding.findMany({
            where: { runId: previousRunId, fingerprint: { in: fingerprints } },
            select: { fingerprint: true },
          })
        : [],
    ]);
    const known = new Set(before.map((r) => r.fingerprint));
    // The date outlives the run it was carried from
    const isNew = (row: OntologyDoctorFinding) =>
      previousRunId !== null && !known.has(row.fingerprint) && row.carriedFromRunId === null && row.carriedFromCheckedAt === null;
    const foldedCount = new Map(folded.map((g) => [g.causedBy, g._count._all]));
    const connectionOf = await this.grantConnections(rows, reader);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [{ ...findingView(row, acknowledgements, connectionOf(row)), foldedCount: foldedCount.get(row.fingerprint) ?? 0, isNew: isNew(row) }] : [];
    });
  }

  /**
   * The connection whose user or role the grant statement of a finding names:
   * that of the source the finding is on. Null without `connections:read` and
   * for whoever does not own the connection (its login is shown to no one else,
   * docs/specs/ACCESS-CONTROL.md), and for a finding whose source is not known (any more).
   */
  private async grantConnections(rows: OntologyDoctorFinding[], reader: FindingReader): Promise<(row: OntologyDoctorFinding) => GrantConnection | null> {
    const none = () => null;
    if (!reader.permissions.includes(PERMISSIONS.CONNECTIONS_READ)) return none;
    const row = rows.find((r) => (r.treatment as unknown as Treatment).action === 'grant_read_access');
    if (!row) return none;
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: row.ontologyId },
      select: {
        semanticModel: { select: { sources: { select: { key: true, connectionId: true, connection: { select: { dbType: true, username: true, options: true } } } } } },
      },
    });
    const sources = ontology?.semanticModel?.sources ?? [];
    const levels = await this.access?.levelsOf(reader, 'connection', sources.map((s) => s.connectionId));
    return ({ evidence }) => {
      const key = sourceKeyOf(evidence as Record<string, unknown>);
      const source = key !== null ? sources.find((s) => s.key === key) : sources.length === 1 ? sources[0] : undefined;
      if (!source || levels?.get(source.connectionId) !== 'owner') return null;
      const { dbType, username, options } = source.connection;
      const role = (options as { role?: unknown } | null)?.role;
      return { dbType, userName: username, role: typeof role === 'string' ? role : null };
    };
  }

  private async requireOntology(ontologyId: string): Promise<void> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
  }

  private async requireRun(ontologyId: string, runId: string) {
    const run = await this.prisma.ontologyDoctorRun.findFirst({
      where: { id: runId, ontologyId },
      select: { id: true, ontologyId: true, createdAt: true, verdict: true, counts: true, layers: true },
    });
    if (!run) throw new NotFoundException(`Doctor run with ID ${runId} not found`);
    return run;
  }
}
