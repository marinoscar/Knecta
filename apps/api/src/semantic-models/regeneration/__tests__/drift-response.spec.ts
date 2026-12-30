/**
 * OD.4 (#572): the drift route shares its catalog listing with the Ontology
 * Doctor. This pins the exact JSON `SemanticModelRegenerationService.drift`
 * answers, so a change of the shared listing cannot change the route.
 */
import { Logger } from '@nestjs/common';
import { SemanticModelRegenerationService } from '../regeneration.service';
import { asAdmin } from '../../../../test/helpers/people';

const field = (name: string, dataType?: string, expression = name) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] },
  ...(dataType ? { ai_context: { data_type: dataType } } : {}),
});
const ds = (name: string, source: string, fields: unknown[]) => ({ name, source, fields });
const col = (name: string, dataType = 'text') => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: false });
const table = (name: string, schema = 'Sales', type = 'TABLE') => ({ name, schema, database: 'shop', type });

const MODEL = {
  version: '0.1.1',
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        ds('orders', 'shop.Sales.Orders', [field('id', 'integer'), field('total', 'text'), field('legacy'), field('net', undefined, 'total - 1')]),
        ds('gone', 'shop.Sales.gone', [field('id')]),
        ds('secret', 'shop.Sales.secret', [field('id')]),
        ds('people', 'shop.hr.people', [field('id')]),
      ],
    },
  ],
};

describe('drift response', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-23T10:00:00.000Z') });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('is exactly this', async () => {
    const prisma = {
      semanticModel: {
        findUnique: jest.fn(async () => ({
          id: 'm1',
          model: MODEL,
          modelVersion: 7,
          sources: [{ key: 'shop', connectionId: 'c1', databaseName: 'shop', connection: { name: 'Shop', dbType: 'postgresql' } }],
        })),
      },
      semanticModelRun: {
        findMany: jest.fn(async ({ where }: any) =>
          where.status === 'completed' ? [{ id: 'r1', report: null }] : [{ selectedSchemas: ['sales', 'ops'] }],
        ),
      },
    };
    const discovery = {
      listTables: jest.fn(async (_c: string, _d: string, schema: string) => {
        if (schema === 'hr') throw new Error('permission denied for schema hr');
        if (schema === 'ops') return { data: [table('tickets', 'ops', 'VIEW')] };
        return { data: [table('Orders'), table('secret'), table('returns')] };
      }),
      listColumns: jest.fn(async (_c: string, _d: string, _s: string, name: string) => {
        if (name === 'secret') throw new Error('connection reset');
        if (name === 'people') throw new Error('permission denied');
        return { data: [col('id', 'integer'), col('total', 'numeric'), col('channel')] };
      }),
    };
    const service = new SemanticModelRegenerationService(prisma as never, discovery as never, {} as never, {} as never, {} as never);

    expect(await service.drift('m1', asAdmin())).toEqual({
      semanticModelId: 'm1',
      modelVersion: 7,
      checkedAt: '2026-12-23T10:00:00.000Z',
      status: 'partial',
      schemas: [
        { schema: 'hr', status: 'inconclusive', reasonCode: 'permission_denied' },
        { schema: 'ops', status: 'checked' },
        { schema: 'sales', status: 'checked' },
      ],
      newTables: [
        { table: 'ops.tickets', type: 'VIEW', previouslyFailed: false },
        { table: 'sales.returns', type: 'TABLE', previouslyFailed: false },
      ],
      removedTables: [{ dataset: 'gone', table: 'sales.gone' }],
      newColumns: [{ dataset: 'orders', table: 'sales.orders', column: 'channel', dataType: 'text' }],
      removedColumns: [{ dataset: 'orders', table: 'sales.orders', field: 'orders.legacy', column: 'legacy' }],
      changedTypes: [{ dataset: 'orders', table: 'sales.orders', field: 'orders.total', column: 'total', modelType: 'text', liveType: 'numeric' }],
      inconclusiveTables: [
        { dataset: 'secret', table: 'sales.secret', reasonCode: 'discovery_failed' },
        { dataset: 'people', table: 'hr.people', reasonCode: 'permission_denied' },
      ],
      uncheckedFields: 1,
      counts: { newTables: 2, removedTables: 1, newColumns: 1, removedColumns: 1, changedTypes: 1 },
      failedTables: [],
    });
    // The stored letter case goes to the catalog, and a removed table is not read
    expect(discovery.listColumns.mock.calls.map((c) => c[3]).sort()).toEqual(['Orders', 'people', 'secret']);
  });
});
