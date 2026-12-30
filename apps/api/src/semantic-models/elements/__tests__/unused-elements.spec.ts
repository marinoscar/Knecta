/** Which elements the SQL that was read shows nowhere (#1350): "not used" is said only when it is known. */
import type { PrismaService } from '../../../prisma/prisma.service';
import { MAX_PROVENANCE_ENTRIES } from '../provenance';
import { unusedElements } from '../unused-elements';

type Row = Parameters<typeof unusedElements>[3][number];
type Read = { runId: string; sourceKey: string | null };

const RUN = 'run-1';
const row = (change: Partial<Record<keyof Row, unknown>> = {}): Row =>
  ({ id: 'x', kind: 'dataset', key: 'orders', runId: RUN, editedByUser: false, evidence: {}, provenance: null, ...change }) as Row;

const source = (key: string, databaseName = `${key}db`) => ({ key, connectionId: `conn-${key}`, databaseName, connection: { name: key, dbType: 'postgresql' } });
const dataset = (name: string, database = 'shopdb', change: object = {}) => ({ name, source: `${database}.public.${name}`, ...change });

async function unused(
  rows: Row[],
  { reads = [{ runId: RUN, sourceKey: 'shop' }] as Read[], sources = [source('shop')], datasets = [dataset('orders'), dataset('customers')] as object[], fragment = {} as object | null } = {},
) {
  const prisma = {
    semanticModelEvidenceRead: { findMany: jest.fn(async (_args: unknown) => reads) },
    semanticModel: { findUnique: jest.fn(async () => ({ sources })) },
  };
  const ids = await unusedElements(prisma as unknown as PrismaService, 'model-1', { semantic_model: [{ datasets }] }, rows, () => fragment as never);
  return { ids: [...ids], prisma };
}

describe('unusedElements (#1350)', () => {
  it('is a dataset whose source had statements read by the run that wrote it', async () => {
    const { ids, prisma } = await unused([row()]);
    expect(ids).toEqual(['x']);
    expect(prisma.semanticModelEvidenceRead.findMany).toHaveBeenCalledWith({
      where: { semanticModelId: 'model-1', runId: { in: [RUN] }, status: { in: ['read', 'partial'] }, statementsParsed: { gt: 0 } },
      select: { runId: true, sourceKey: true },
    });
  });

  it.each([
    ['a field, of which only filters and groupings are claimed', row({ kind: 'field', key: 'orders.id' })],
    ['a row that no run wrote', row({ runId: null })],
    ['a row that a person edited', row({ editedByUser: true })],
    ['a row with a regenerated version', row({ evidence: { regeneration: { runId: 'run-2' } } })],
    ['a row that a view shows', row({ provenance: [{ kind: 'view', viewName: 'public.v' }] })],
    ['a row that statements show', row({ provenance: [{ kind: 'query_history', statements: 2 }] })],
    ['a row whose provenance is full, so something may be left out', row({ provenance: Array.from({ length: MAX_PROVENANCE_ENTRIES }, () => ({ kind: 'note' })) })],
  ])('says nothing of %s, and reads no table for it', async (_title, given) => {
    const { ids, prisma } = await unused([given]);
    expect(ids).toEqual([]);
    expect(prisma.semanticModelEvidenceRead.findMany).not.toHaveBeenCalled();
    expect(prisma.semanticModel.findUnique).not.toHaveBeenCalled();
  });

  it('can tell of a row with fewer entries than the most, whatever its provenance is', async () => {
    const rows = [
      row({ id: 'a', provenance: [{ kind: 'note' }] }),
      row({ id: 'b', provenance: [] }),
      row({ id: 'c', provenance: undefined }),
      row({ id: 'd', provenance: Array.from({ length: MAX_PROVENANCE_ENTRIES - 1 }, () => ({ kind: 'note' })) }),
    ];
    expect((await unused(rows)).ids).toEqual(['a', 'b', 'c', 'd']);
  });

  it('says nothing when the run read no statement', async () => {
    expect((await unused([row()], { reads: [] })).ids).toEqual([]);
  });

  it('asks only for the runs of the rows that can be told, each once', async () => {
    const { prisma } = await unused([row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c', runId: 'run-2', editedByUser: true })]);
    expect(prisma.semanticModelEvidenceRead.findMany.mock.calls[0][0]).toMatchObject({ where: { runId: { in: [RUN] } } });
  });

  it('counts only the reads of the run that wrote the row', async () => {
    expect((await unused([row()], { reads: [{ runId: 'run-2', sourceKey: 'shop' }] })).ids).toEqual([]);
  });

  describe('a relationship and a metric', () => {
    const join = row({ kind: 'relationship', key: 'o_c' });
    const metric = (datasetsUsed?: unknown) => row({ kind: 'metric', key: 'revenue', evidence: datasetsUsed === undefined ? {} : { datasetsUsed } });

    it('are unused when all their datasets are on a source that was read', async () => {
      expect((await unused([join], { fragment: { from: 'orders', to: 'customers' } })).ids).toEqual(['x']);
      expect((await unused([metric(['orders', 'customers'])])).ids).toEqual(['x']);
    });

    it('say nothing of a metric with CASE, which a view shows in another form (#1348)', async () => {
      const formula = (expression: string) => ({ expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
      expect((await unused([metric(['orders'])], { fragment: formula("SUM(case when orders.status = 'paid' THEN orders.total END)") })).ids).toEqual([]);
      expect((await unused([metric(['orders'])], { fragment: formula('SUM(orders.case_total)') })).ids).toEqual(['x']);
    });

    it.each([
      ['a relationship without a fragment', join, null],
      ['a relationship with a dataset that is not in the model', join, { from: 'orders', to: 'gone' }],
      ['a metric that names no dataset', metric(), {}],
      ['a metric with an empty list of datasets', metric([]), {}],
      ['a metric whose datasets are no list', metric('orders'), {}],
    ])('say nothing for %s', async (_title, given, fragment) => {
      expect((await unused([given], { fragment })).ids).toEqual([]);
    });
  });

  describe('several connections', () => {
    const sources = [source('shop'), source('support')];
    const datasets = [dataset('orders'), dataset('tickets', 'supportdb')];
    const rows = [row({ id: 'shop' }), row({ id: 'support', key: 'tickets' })];

    it('need the read to be of the source of the element', async () => {
      expect((await unused(rows, { sources, datasets, reads: [{ runId: RUN, sourceKey: 'support' }] })).ids).toEqual(['support']);
    });

    it('cannot use a SQL file, which does not say which connection it is about', async () => {
      expect((await unused(rows, { sources, datasets, reads: [{ runId: RUN, sourceKey: null }] })).ids).toEqual([]);
    });

    it('say nothing of a relationship between them', async () => {
      const both = [{ runId: RUN, sourceKey: 'shop' }, { runId: RUN, sourceKey: 'support' }];
      expect((await unused([row({ kind: 'relationship' })], { sources, datasets, reads: both, fragment: { from: 'orders', to: 'tickets' } })).ids).toEqual([]);
    });
  });

  it('takes a SQL file for the one source of a model with one connection', async () => {
    expect((await unused([row()], { reads: [{ runId: RUN, sourceKey: null }] })).ids).toEqual(['x']);
  });

  it('says nothing of a dataset from a query', async () => {
    const datasets = [{ name: 'orders', source: 'SELECT id FROM public.orders' }];
    expect((await unused([row()], { datasets })).ids).toEqual([]);
  });
});
