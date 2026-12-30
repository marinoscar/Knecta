/**
 * "Check again" and the check before saving for a relationship between two
 * connections (#645): each side is read on its own connection.
 */
import { HttpException } from '@nestjs/common';
import { readKnectaExtension, setKnectaValues } from '../../agent/osi/knecta-extensions';
import { hashSemanticModel } from '../../utils/semantic-model-hash';
import { SOURCES, Table, column, datasetOf, duckWarehouse, range } from '../../agent/relationships/cross-source/__tests__/duck-warehouse';
import { checkElementSchema } from '../../dto/elements.dto';
import { ElementCheckService } from '../element-check.service';
import { RelationshipRecheckService } from '../relationship-recheck.service';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { createFakePrisma } from './fake-prisma';
import { SourceChoiceService } from '../../sources/source-choice';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';
const codes = (n: number, value = (i: number) => `c-${i * 13}`) => range(n, value);

const tables = (orderCodes: unknown[]): Table[] => [
  { side: 'a', name: 'orders', columns: [column('customer_code', 'text', orderCodes)] },
  { side: 'b', name: 'customers', columns: [column('customer_code', 'text', codes(60), { isKey: true }), column('other', 'text', codes(60, (i) => `o-${i}`))] },
];

const storedSources = SOURCES.map((s) => ({ ...s, connection: { name: s.key, dbType: s.dbType } }));
const FRAGMENT = { name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_code'], to_columns: ['customer_code'] };

const open: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

async function setup(opts: { rows?: unknown[]; sources?: unknown[] } = {}) {
  const inBoth = tables(opts.rows ?? codes(40));
  const warehouse = await duckWarehouse(inBoth);
  open.push(warehouse.close);
  const prisma: any = createFakePrisma();
  const document = {
    version: '0.1.1',
    semantic_model: [{ name: 'shop', datasets: inBoth.map(datasetOf), relationships: [{ ...FRAGMENT }], metrics: [] }],
  };
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', model: document, modelVersion: 1, connectionId: 'conn-a', databaseName: 'db', sources: opts.sources ?? storedSources },
  });
  const elements = new SemanticModelElementsService(prisma);
  await elements.ensureRows(model.id);
  // The feature being off does not stop a check of what a model already has
  const settings: any = { getSettings: async () => ({ semanticModel: { crossSource: { enabled: false } } }) };
  const recheckService = new (class extends RelationshipRecheckService {
    protected runner() {
      return warehouse.runner;
    }
  })(prisma, {} as any, settings);
  const row = () => prisma.elements.find((e: any) => e.kind === 'relationship');
  const stored = () => prisma.models[0].model;
  const relationship = () => stored().semantic_model[0].relationships[0];
  const recheck = () => recheckService.recheck(model.id, row().id, prisma.models[0].modelVersion, asAdmin(USER));
  return { prisma, warehouse, elements, settings, id: model.id as string, row, stored, relationship, recheck };
}

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: HttpException) => ({ status: e.getStatus(), ...(e.getResponse() as { code: string }) }),
  );

describe('check again between two connections', () => {
  it('reads each side on its own connection and marks the relationship', async () => {
    const t = await setup();
    const result = await t.recheck();
    expect(result.element).toMatchObject({ checkStatus: 'passed', evidence: { kind: 'cross_source', sampledKeys: 40, matchRate: 1 } });
    const where = t.warehouse.calls.filter((c) => c.method === 'readKeys').map((c) => [(c.request as any).table.table, c.connectionId]);
    expect(new Set(where.map(String))).toEqual(new Set(['orders,conn-a', 'customers,conn-b']));
    expect(readKnectaExtension(t.relationship()).cross_source).toBe(true);
    expect(JSON.stringify([result, t.prisma.audits, t.stored()])).not.toContain('c-13');
  });

  it('takes the mark off once both datasets are in one connection', async () => {
    const t = await setup();
    await t.recheck();
    for (const d of t.stored().semantic_model[0].datasets) setKnectaValues(d, { source_key: 'b' });
    t.warehouse.runner.runRelationshipProof = async () => Promise.reject(new Error('down'));
    await t.recheck();
    expect(readKnectaExtension(t.relationship())).not.toHaveProperty('cross_source');
  });

  it('does not change the model hash by the mark', async () => {
    const t = await setup();
    await t.recheck();
    const marked = t.stored();
    const without = JSON.parse(JSON.stringify(marked));
    setKnectaValues(without.semantic_model[0].relationships[0], { cross_source: undefined });
    expect(JSON.stringify(without)).not.toContain('cross_source');
    expect(hashSemanticModel(marked)).toBe(hashSemanticModel(without));
  });

  it('cannot be accepted after it failed', async () => {
    const t = await setup({ rows: codes(40, (i) => `gone-${i}`) });
    expect((await t.recheck()).element).toMatchObject({ checkStatus: 'failed', reasonCode: 'join_empty' });
    expect(await refusal(t.elements.review(t.id, t.row().id, 'accepted', 2, USER))).toMatchObject({
      status: 409,
      code: 'RELATIONSHIP_NOT_PROVEN',
    });
  });

  it('refuses a model without a connection', async () => {
    const t = await setup({ sources: [] });
    expect(await refusal(t.recheck())).toMatchObject({ status: 409, code: 'MODEL_SOURCE_MISSING' });
    expect(t.warehouse.calls).toEqual([]);
  });
});

describe('the check before saving between two connections', () => {
  const check = async (rows: unknown[]) => {
    const t = await setup({ rows });
    const service = new ElementCheckService(t.prisma, t.warehouse.runner as any, t.settings, new SourceChoiceService(t.prisma, {} as never));
    const fragment = { ...FRAGMENT, name: 'second' };
    return service.check(t.id, checkElementSchema.parse({ kind: 'relationship', fragment }), undefined, asAdmin(USER));
  };

  it('counts what is left over in sampled keys, not rows', async () => {
    const result = await check([...codes(40), 'x-1', 'x-2', 'x-2']);
    expect(result.check).toMatchObject({ status: 'passed', evidence: { kind: 'cross_source', sampledKeys: 42, matchedKeys: 40 } });
    expect(result.warnings).toEqual([{ code: 'rows_without_match', message: '2 sampled keys without a match', count: 2 }]);
  });

  it('answers the outcome of a proof that fails', async () => {
    expect((await check(codes(40, (i) => `gone-${i}`))).check).toMatchObject({ status: 'failed', reasonCode: 'join_empty' });
  });
});
