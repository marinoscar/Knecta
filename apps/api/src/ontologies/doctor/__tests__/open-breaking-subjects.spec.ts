/**
 * OD.17 (#585): `DoctorReadService.openBreakingSubjects`. The findings are the
 * real ones of the check modules on the fixture ontology, prepared as a run
 * stores them; only PrismaService is faked.
 */
import { matchBreakingSubjects } from '../../../data-agent/agent/utils/source-changes';
import { carryForward } from '../carry-forward';
import { runModelChecks } from '../checks/model-checks';
import { runWarehouseChecks } from '../checks/warehouse-checks';
import type { DependencyInput } from '../dependency-index';
import { doctorSubject, emptyAffects, type DoctorFindingCode, type DoctorSeverity, type DoctorSubject, type RawFinding } from '../doctor.types';
import { DoctorReadService } from '../doctor-read.service';
import { prepareFindings, type PreparedFinding } from '../prepare-findings';
import { doctorFixture } from './doctor-fixture';
import { dropColumn, indexOf, readCatalog, Warehouse, warehouseOf, oneSourceCatalog } from './fake-warehouse';

const CREATED = new Date('2026-12-20T08:00:00.000Z');
const FINISHED = new Date('2026-12-20T08:01:00.000Z');

async function findings(vary: (w: Warehouse) => void, input: DependencyInput = doctorFixture()): Promise<PreparedFinding[]> {
  const catalog = await readCatalog(input, warehouseOf(input, vary));
  const index = indexOf(input);
  const raw = [
    ...runWarehouseChecks({ model: input.model, catalog, index, renameSuggestion: true }).findings,
    ...runModelChecks({ model: input.model, catalog: oneSourceCatalog(input, catalog), index, elements: [] }).findings,
  ];
  return prepareFindings({ findings: raw, firstSeen: new Map(), now: CREATED, treatment: null });
}

function service(rows: unknown[], run: unknown = { id: 'run-1', createdAt: CREATED, finishedAt: FINISHED }) {
  const prisma = {
    ontologyDoctorRun: { findFirst: jest.fn(async () => run) },
    ontologyDoctorFinding: { findMany: jest.fn(async (_args: any) => rows) },
  };
  return { prisma, read: new DoctorReadService(prisma as never, {} as never, {} as never) };
}

const breaking = (all: PreparedFinding[]) => all.filter((f) => f.severity === 'breaking');
const listed = (subjects: Array<{ kind: string; name: string }>) => subjects.map((s) => `${s.kind} ${s.name}`).sort();

describe('DoctorReadService.openBreakingSubjects', () => {
  it('reads the breaking findings of the latest completed run of the ontology, folded ones and all', async () => {
    const { prisma, read } = service([]);
    expect(await read.openBreakingSubjects('ont-1')).toEqual({ runId: 'run-1', checkedAt: FINISHED.toISOString(), subjects: [] });
    expect(prisma.ontologyDoctorRun.findFirst).toHaveBeenCalledWith({
      where: { ontologyId: 'ont-1', status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, finishedAt: true },
    });
    // No filter on causedBy or on acknowledgement
    expect(prisma.ontologyDoctorFinding.findMany.mock.calls[0][0].where).toEqual({ runId: 'run-1', severity: 'breaking' });
  });

  it('is null when no run has completed, and reads no finding', async () => {
    const { prisma, read } = service([], null);
    expect(await read.openBreakingSubjects('ont-1')).toBeNull();
    expect(prisma.ontologyDoctorFinding.findMany).not.toHaveBeenCalled();
  });

  it('dates a run without an end by its creation', async () => {
    const { read } = service([], { id: 'run-1', createdAt: CREATED, finishedAt: null });
    expect((await read.openBreakingSubjects('ont-1'))!.checkedAt).toBe(CREATED.toISOString());
  });

  it('a removed column: the column, its field, the relationship and the metrics that need it', async () => {
    const rows = breaking(await findings((w) => dropColumn(w, 'crm.customers', 'region_code')));
    const { read } = service(rows);
    const { subjects } = (await read.openBreakingSubjects('ont-1'))!;
    expect(listed(subjects)).toEqual([
      'column customers.region_code',
      'field customers.region_code',
      'metric Customers per region',
      'metric Revenue by region',
      'relationship customers_to_sales_regions',
    ]);
    expect(new Set(subjects.map((s) => s.findingCode))).toEqual(new Set(['column_removed']));
    expect(subjects.every((s) => s.cause.kind === 'column' && s.cause.dataset === 'customers' && s.cause.field === 'region_code')).toBe(true);

    const need = { datasets: ['customers'], statements: ['SELECT c.region_code FROM crm.customers c'], databaseType: 'postgresql', schemas: [{ name: 'customers', source: 'warehouse.crm.customers' }] };
    expect(matchBreakingSubjects(subjects, need).map((s) => s.kind)).toContain('column');
  });

  it('a removed table: its dataset, with the fields and relationships on it', async () => {
    const rows = breaking(await findings((w) => w.tables.delete('crm.customers')));
    const { subjects } = (await service(rows).read.openBreakingSubjects('ont-1'))!;
    expect(listed(subjects)).toEqual(expect.arrayContaining(['dataset customers', 'relationship orders_to_customers', 'metric Revenue by region']));
    expect(subjects.find((s) => s.kind === 'dataset')).toMatchObject({ name: 'customers', findingCode: 'table_removed' });
    expect(subjects.filter((s) => s.kind === 'dataset' && s.name === 'customers')).toHaveLength(1);
  });

  it('lists each element once, with the source change before what it causes, whatever the order of the rows', async () => {
    const rows = breaking(await findings((w) => dropColumn(w, 'crm.customers', 'region_code')));
    const forward = (await service(rows).read.openBreakingSubjects('ont-1'))!.subjects;
    const backward = (await service([...rows].reverse()).read.openBreakingSubjects('ont-1'))!.subjects;
    expect(listed(backward)).toEqual(listed(forward));
    expect(new Set(backward.map((s) => s.findingCode))).toEqual(new Set(['column_removed']));
    expect(new Set(listed(forward)).size).toBe(forward.length);
  });

  it('splits the key of a metric of a dataset, and leaves concepts and verified queries out', async () => {
    const row = {
      code: 'metric_unresolved',
      causedBy: null,
      evidence: {},
      subject: { kind: 'metric', key: 'orders::Basket size' },
      affects: { concepts: [{ key: 'Order', name: 'Order' }], verifiedQueries: [{ key: 'q1', name: 'q1' }] },
    };
    const concept = { code: 'model_rule_broken', causedBy: null, evidence: {}, subject: { kind: 'concept', key: 'Order' }, affects: {} };
    const { subjects } = (await service([row, concept]).read.openBreakingSubjects('ont-1'))!;
    expect(subjects).toEqual([
      { kind: 'metric', name: 'Basket size', dataset: 'orders', findingCode: 'metric_unresolved', cause: { kind: 'metric', name: 'orders::Basket size' } },
    ]);
  });

  describe('findings of the full examination', () => {
    const REL = 'orders_to_customers';
    const METRIC = 'Revenue by region';
    const raw = (code: DoctorFindingCode, severity: DoctorSeverity, subject: DoctorSubject, over: Partial<RawFinding> = {}): RawFinding => ({
      code,
      severity,
      layer: 'semantic_model',
      subject,
      concepts: [],
      affects: emptyAffects(),
      evidence: {},
      ...over,
    });
    const proof = raw('relationship_proof_failed', 'breaking', doctorSubject.relationship(REL), { evidence: { reason: 'join_empty' } });
    const dryRun = raw('metric_dry_run_failed', 'breaking', doctorSubject.metric(METRIC), { evidence: { reason: 'dry_run_failed' } });
    const prepare = (list: Parameters<typeof prepareFindings>[0]['findings']) =>
      prepareFindings({ findings: list, firstSeen: new Map(), now: CREATED, treatment: null });
    const open = async (rows: PreparedFinding[]) => (await service(breaking(rows)).read.openBreakingSubjects('ont-1'))!.subjects;

    const expected = [
      { kind: 'metric', name: METRIC, findingCode: 'metric_dry_run_failed', cause: { kind: 'metric', name: METRIC } },
      { kind: 'relationship', name: REL, findingCode: 'relationship_proof_failed', cause: { kind: 'relationship', name: REL } },
    ];
    const byKind = (a: { kind: string }, b: { kind: string }) => (a.kind < b.kind ? -1 : 1);

    it('a relationship that joins no row and a metric that does not run', async () => {
      expect((await open(prepare([proof, dryRun]))).sort(byKind)).toEqual(expected);
    });

    it('the same when a later quick check-up kept them', async () => {
      const full = prepare([proof, dryRun]);
      const { carried } = carryForward({
        fullRun: { id: 'run-full', modelHash: 'h', finishedAt: CREATED },
        findings: full,
        modelHash: 'h',
        current: { model: doctorFixture().model, verifiedQueries: [] },
      });
      expect(carried).toHaveLength(2);
      expect((await open(prepare(carried))).sort(byKind)).toEqual(expected);
    });

    it('a change in the source explains the element before its failed proof does', async () => {
      const removed = raw('column_removed', 'breaking', doctorSubject.column('orders', 'customer_id'), {
        layer: 'warehouse',
        affects: { ...emptyAffects(), relationships: [{ kind: 'relationship', key: REL, name: REL }] },
      });
      const subjects = await open(prepare([proof, removed]));
      expect(subjects.filter((s) => s.kind === 'relationship')).toEqual([expect.objectContaining({ name: REL, findingCode: 'column_removed' })]);
    });

    it('nothing for a degraded or inconclusive result', async () => {
      const { prisma, read } = service([]);
      await read.openBreakingSubjects('ont-1');
      const { where } = prisma.ontologyDoctorFinding.findMany.mock.calls[0][0];
      const rows = prepare([
        raw('relationship_proof_failed', 'degraded', doctorSubject.relationship(REL)),
        raw('relationship_orphan_rows', 'degraded', doctorSubject.relationship('orders_to_products')),
        raw('relationship_proof_inconclusive', 'inconclusive', doctorSubject.relationship('customers_to_sales_regions')),
        raw('metric_dry_run_failed', 'degraded', doctorSubject.metric(METRIC)),
        raw('metric_dry_run_inconclusive', 'inconclusive', doctorSubject.metric('Customers per region')),
        raw('examination_incomplete', 'inconclusive', doctorSubject.ontology()),
      ]);
      // The database applies `where`
      expect(rows.filter((r) => r.severity === where.severity)).toEqual([]);
    });

    it('nothing for a verified query, the ontology or the graph, even with a breaking severity and elements in affects', async () => {
      const affects = { ...emptyAffects(), metrics: [{ kind: 'metric' as const, key: METRIC, name: METRIC }] };
      const rows = prepare([
        raw('verified_query_dry_run_failed', 'breaking', doctorSubject.verifiedQuery('q1'), { affects }),
        raw('ontology_not_ready', 'breaking', doctorSubject.ontology(), { affects }),
        raw('graph_out_of_sync', 'breaking', { ...doctorSubject.ontology(), key: 'graph:physical' }, { affects }),
        raw('graph_unreachable', 'breaking', { ...doctorSubject.ontology(), key: 'graph' }, { affects }),
      ]);
      expect(await open(rows)).toEqual([]);
    });
  });
});
