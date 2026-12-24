/** #648: the source key a person gave for a statement whose tables do not tell its connection. */
import { setSourceKey } from '../../semantic-models/sources/dataset-source';
import { updateVerifiedQuerySchema } from './dto/verified-query.dto';
import { VerifiedQueriesService } from './verified-queries.service';

const ONTOLOGY = '11111111-1111-4111-8111-111111111111';
const USER = 'user-1';
/** In both sources. */
const AMBIGUOUS = 'SELECT order_id FROM public.orders';
/** In `ops` only. */
const CLEAR = 'SELECT staff_id FROM public.staff';

const source = (key: string, n: number) => ({ key, connectionId: `conn-${n}`, databaseName: key, connection: { name: key, dbType: 'postgresql' } });
const datasetIn = (key: string, name: string, table: string) => {
  const d = { name, source: `${key}.public.${table}`, fields: [] };
  setSourceKey(d as never, key);
  return d;
};
const MODEL = { semantic_model: [{ name: 'm', datasets: [datasetIn('shop', 'orders', 'orders'), datasetIn('ops', 'ops_orders', 'orders'), datasetIn('ops', 'staff', 'staff')] }] };

describe('VerifiedQueriesService: the stored source key', () => {
  let rows: Map<string, any>;
  let prisma: any;
  let discovery: any;
  let service: VerifiedQueriesService;
  let sources: ReturnType<typeof source>[];

  beforeEach(() => {
    rows = new Map();
    sources = [source('shop', 1), source('ops', 2)];
    prisma = {
      $transaction: jest.fn(async (work: any) =>
      // The row lock of a write reads the status of the ontology
      typeof work === 'function' ? work({ ...prisma, $queryRaw: jest.fn(async () => [{ status: 'ready' }]) }) : [],
    ),
      ontology: { findUnique: jest.fn(async () => ({ id: ONTOLOGY, semanticModelId: 'sm-1', semanticModel: { model: MODEL, sources } })) },
      auditEvent: { create: jest.fn(async () => ({})) },
      dataAgentVerifiedQuery: {
        create: jest.fn(async ({ data }: any) => (rows.set('vq-1', { id: 'vq-1', ...data }), rows.get('vq-1'))),
        findFirst: jest.fn(async ({ where }: any) => rows.get(where.id) ?? null),
        findMany: jest.fn(async () => [...rows.values()].filter((r) => r.status === 'active')),
        update: jest.fn(async ({ where, data }: any) => (rows.set(where.id, { ...rows.get(where.id), ...data }), rows.get(where.id))),
      },
    };
    discovery = { validateQuery: jest.fn(async () => ({ data: { ok: true }, timings: {} })) };
    service = new VerifiedQueriesService(prisma, { getProvider: () => ({ generateEmbedding: async () => [1] }) } as any, discovery);
  });

  const stored = () => rows.get('vq-1');
  const connections = () => discovery.validateQuery.mock.calls.map((c: unknown[]) => c[0]);
  const lastAudit = () => prisma.auditEvent.create.mock.calls.at(-1)[0].data;
  const create = async (sql = AMBIGUOUS, sourceKey: string | null | undefined = 'ops') => {
    const item = await service.create(ONTOLOGY, { question: 'Orders', sql, sourceKey } as never, USER);
    discovery.validateQuery.mockClear();
    return item;
  };
  const refusedWith = (code: string) => ({ status: 422, response: expect.objectContaining({ code }) });

  it('stores it when it was needed, returns it and audits the key without the SQL', async () => {
    expect(await create()).toMatchObject({ sourceKey: 'ops' });
    expect(prisma.dataAgentVerifiedQuery.create.mock.calls[0][0].select.sourceKey).toBe(true);
    expect(lastAudit().meta.sourceKey).toBe('ops');
    expect(JSON.stringify(lastAudit())).not.toContain('SELECT');
  });

  it('stores null when the tables tell the source alone', async () => {
    expect(await create(CLEAR, 'ops')).toMatchObject({ sourceKey: null });
    expect(lastAudit().meta).not.toHaveProperty('sourceKey');
  });

  it('refuses a key the model does not have', async () => {
    await expect(create(AMBIGUOUS, 'lake')).rejects.toMatchObject(refusedWith('VERIFIED_QUERY_SOURCE_INVALID'));
    expect(rows.size).toBe(0);
  });

  it('validate and the check after a rebuild run on the stored source', async () => {
    await create();
    expect((await service.validate(ONTOLOGY, 'vq-1', USER)).validation.ok).toBe(true);
    expect(await service.revalidateForOntology(ONTOLOGY, USER)).toEqual({ checked: 1, disabled: [] });
    expect(connections()).toEqual(['conn-2', 'conn-2']);
  });

  it('a stored key the model no longer has is refused, also when one source is left', async () => {
    await create();
    sources = [source('shop', 1)];
    const rebuilt = await service.revalidateForOntology(ONTOLOGY, USER);
    expect(rebuilt.disabled).toHaveLength(1);
    expect(stored().status).toBe('disabled');
    await expect(service.update(ONTOLOGY, 'vq-1', { status: 'active' }, USER)).rejects.toMatchObject(refusedWith('VERIFIED_QUERY_SOURCE_INVALID'));
    await expect(service.validate(ONTOLOGY, 'vq-1', USER)).rejects.toMatchObject(refusedWith('VERIFIED_QUERY_SOURCE_INVALID'));
    expect(discovery.validateQuery).not.toHaveBeenCalled();
  });

  it('validate disables an active query whose stored key is gone, and names the code in the audit', async () => {
    await create();
    sources = [source('shop', 1), source('lake', 3)];
    await expect(service.validate(ONTOLOGY, 'vq-1', USER)).rejects.toMatchObject(refusedWith('VERIFIED_QUERY_SOURCE_INVALID'));
    expect(stored()).toMatchObject({ status: 'disabled', sourceKey: 'ops', lastValidationError: expect.any(String) });
    expect(lastAudit().meta).toMatchObject({ reason: 'VERIFIED_QUERY_SOURCE_INVALID' });
  });

  it('validate with another key runs there and keeps it; a wrong one changes nothing', async () => {
    await create();
    const { item } = await service.validate(ONTOLOGY, 'vq-1', USER, 'shop');
    expect(item).toMatchObject({ sourceKey: 'shop' });
    expect(connections()).toEqual(['conn-1']);
    expect(lastAudit().meta).toMatchObject({ sourceKey: 'shop', fields: ['validation', 'sourceKey'] });
    await expect(service.validate(ONTOLOGY, 'vq-1', USER, 'lake')).rejects.toMatchObject(refusedWith('VERIFIED_QUERY_SOURCE_INVALID'));
    expect(stored()).toMatchObject({ sourceKey: 'shop', status: 'active' });
  });

  it('update moves it to another source and checks it there', async () => {
    await create();
    expect(await service.update(ONTOLOGY, 'vq-1', { sourceKey: 'shop' }, USER)).toMatchObject({ sourceKey: 'shop' });
    expect(connections()).toEqual(['conn-1']);
    expect(lastAudit().meta).toMatchObject({ fields: ['sourceKey'], sourceKey: 'shop' });
  });

  it('null clears it, which an ambiguous statement cannot do without', async () => {
    await create();
    await expect(service.update(ONTOLOGY, 'vq-1', { sourceKey: null }, USER)).rejects.toMatchObject(refusedWith('VERIFIED_QUERY_SOURCE_AMBIGUOUS'));
    expect(await service.update(ONTOLOGY, 'vq-1', { sql: CLEAR, sourceKey: null }, USER)).toMatchObject({ sourceKey: null });
  });

  it('changed SQL is decided again: the stored key does not speak for it', async () => {
    await create();
    await expect(service.update(ONTOLOGY, 'vq-1', { sql: `${AMBIGUOUS} LIMIT 5` }, USER)).rejects.toMatchObject(refusedWith('VERIFIED_QUERY_SOURCE_AMBIGUOUS'));
    expect(await service.update(ONTOLOGY, 'vq-1', { sql: `${AMBIGUOUS} LIMIT 5`, sourceKey: 'shop' }, USER)).toMatchObject({ sourceKey: 'shop' });
    expect(await service.update(ONTOLOGY, 'vq-1', { sql: CLEAR }, USER)).toMatchObject({ sourceKey: null });
  });

  it('a new question or note leaves it alone and runs nothing', async () => {
    await create();
    expect(await service.update(ONTOLOGY, 'vq-1', { notes: 'net', sourceKey: 'ops' }, USER)).toMatchObject({ sourceKey: 'ops', notes: 'net' });
    expect(discovery.validateQuery).not.toHaveBeenCalled();
  });

  it('a body with only a source key is a change', () => {
    expect(updateVerifiedQuerySchema.safeParse({ sourceKey: null }).success).toBe(true);
    expect(updateVerifiedQuerySchema.safeParse({}).success).toBe(false);
  });
});
