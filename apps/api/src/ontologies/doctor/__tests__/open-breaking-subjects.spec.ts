/**
 * OD.17 (#585): `DoctorReadService.openBreakingSubjects`. The findings are the
 * real ones of the check modules on the fixture ontology, prepared as a run
 * stores them; only PrismaService is faked.
 */
import { matchBreakingSubjects } from '../../../data-agent/agent/utils/source-changes';
import { runModelChecks } from '../checks/model-checks';
import { runWarehouseChecks } from '../checks/warehouse-checks';
import type { DependencyInput } from '../dependency-index';
import { DoctorReadService } from '../doctor-read.service';
import { prepareFindings, type PreparedFinding } from '../prepare-findings';
import { doctorFixture } from './doctor-fixture';
import { dropColumn, indexOf, readCatalog, Warehouse, warehouseOf } from './fake-warehouse';

const CREATED = new Date('2026-12-20T08:00:00.000Z');
const FINISHED = new Date('2026-12-20T08:01:00.000Z');

async function findings(vary: (w: Warehouse) => void, input: DependencyInput = doctorFixture()): Promise<PreparedFinding[]> {
  const catalog = await readCatalog(input, warehouseOf(input, vary));
  const index = indexOf(input);
  const raw = [
    ...runWarehouseChecks({ model: input.model, catalog, index, renameSuggestion: true }).findings,
    ...runModelChecks({ model: input.model, catalog, index, elements: [] }).findings,
  ];
  return prepareFindings({ findings: raw, firstSeen: new Map(), now: CREATED, treatment: null });
}

function service(rows: unknown[], run: unknown = { id: 'run-1', createdAt: CREATED, finishedAt: FINISHED }) {
  const prisma = {
    ontologyDoctorRun: { findFirst: jest.fn(async () => run) },
    ontologyDoctorFinding: { findMany: jest.fn(async (_args: any) => rows) },
  };
  return { prisma, read: new DoctorReadService(prisma as never, {} as never) };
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
});
