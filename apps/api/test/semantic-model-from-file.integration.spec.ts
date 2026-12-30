/**
 * #958: `POST /api/semantic-models/import` over HTTP: who may call it, what a
 * dry run and a failed check write (nothing), a file that comes back from the
 * export as it was (0.1.1 and 0.3, the example kit included), its element
 * rows, two connections, the database rewrite, and what audit and logs hold.
 * Mocked database and catalog listing; the writes run against PostgreSQL in
 * semantic-model-sources-from-file.pg.integration.spec.ts.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as jsYaml from 'js-yaml';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock, mockPrismaTransaction } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader, TestUser } from './helpers/auth-mock.helper';
import { createMockSemanticModel } from './fixtures/test-data.factory';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { exportToOssie03 } from '../src/semantic-models/agent/osi/ossie-03';

const ROUTE = '/api/semantic-models/import';
const KIT = readFileSync(join(__dirname, '../../../examples/adventure-works/semantic-model.yaml'), 'utf8');

const VENTAS = '11111111-1111-4111-8111-111111111111';
const SOPORTE = '22222222-2222-4222-8222-222222222222';
const KIT_CONNECTION = '33333333-3333-4333-8333-333333333333';
const UNTESTED = '44444444-4444-4444-8444-444444444444';
const UNKNOWN = '55555555-5555-4555-8555-555555555555';
const MODEL_ID = '66666666-6666-4666-8666-666666666666';

const CONNECTIONS: Record<string, { id: string; name: string; dbType: string; lastTestResult: boolean | null }> = {
  [VENTAS]: { id: VENTAS, name: 'Ventas', dbType: 'postgresql', lastTestResult: true },
  [SOPORTE]: { id: SOPORTE, name: 'Soporte', dbType: 'postgresql', lastTestResult: true },
  [KIT_CONNECTION]: { id: KIT_CONNECTION, name: 'Adventure Works', dbType: 'postgresql', lastTestResult: true },
  [UNTESTED]: { id: UNTESTED, name: 'Nuevo', dbType: 'postgresql', lastTestResult: null },
};

const parse = (text: string): any => jsYaml.load(text, { schema: jsYaml.CORE_SCHEMA });

/** The extension `data` strings are JSON: compared as values, not as text. */
function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, k === 'data' && typeof v === 'string' && v.startsWith('{') ? canonical(JSON.parse(v)) : canonical(v)]),
  );
}

const expr = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
const column = (name: string) => ({ name, expression: expr(name), ai_context: { synonyms: [] } });
const table = (name: string, source: string, fields: string[], extra: Record<string, unknown> = {}) => ({
  name,
  source,
  primary_key: [fields[0]],
  description: `Zzdescripcion de ${name}`,
  ai_context: { synonyms: [] },
  fields: fields.map(column),
  ...extra,
});
const knecta = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];
const model = (datasets: unknown[]) => ({
  version: '0.1.1',
  semantic_model: [{ name: 'Tienda', description: 'Zzdescripcion del modelo', ai_context: { synonyms: [], instructions: '' }, datasets }],
});
/** Every dataset of the shop: two tables in `shop`, one in `helpdesk`. */
const twoDatabases = () =>
  model([
    table('clientes', 'shop.public.zz_clientes', ['cliente_id', 'nombre']),
    table('pedidos', 'shop.public.zz_pedidos', ['pedido_id', 'cliente_id']),
    table('reclamos', 'helpdesk.public.zz_reclamos', ['reclamo_id', 'asunto']),
  ]);
const QUERY = 'SELECT pedido_id, cliente_id FROM public.zz_pedidos WHERE pedido_id > 0';
const withQuery = (sql = QUERY, extra: Record<string, unknown> = {}) =>
  model([
    table('clientes', 'shop.public.zz_clientes', ['cliente_id', 'nombre']),
    table('pedidos', 'shop.public.zz_pedidos', ['pedido_id', 'cliente_id']),
    table('abiertos', sql, ['pedido_id', 'cliente_id'], {
      custom_extensions: knecta({ source_kind: 'query', source_keys: ['ventas'], ...extra }),
    }),
  ]);

/** Words of the documents above and of the kit that neither audit nor logs may hold. */
const PRIVATE = /SELECT|WITH quota|zz_|Zzdescripcion|salesorder|SalesPersonQuota|Sales value after|product specifications/i;

describe('POST /api/semantic-models/import (integration)', () => {
  let context: TestContext;
  let tables: Record<string, string[]>;
  let listTables: jest.SpyInstance;
  let logged: string[];
  let requestLog: string[];

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    requestLog = [];
    context = await createTestApp({ useMockDatabase: true, requestLog: (line) => requestLog.push(line) });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    mockPrismaTransaction();
    const prisma = context.prismaMock;
    prisma.semanticModel.findMany.mockResolvedValue([]);
    prisma.semanticModel.create.mockImplementation(async ({ data }: any) => ({ id: MODEL_ID, name: data.name, modelVersion: 1 }));
    // The change history reads the created model back
    prisma.semanticModel.findUnique.mockImplementation(async () => ({ model: createData().model, modelVersion: 1 }));
    prisma.semanticModelElement.findMany.mockResolvedValue([]);
    prisma.semanticModelElement.createMany.mockResolvedValue({ count: 0 });
    prisma.dataConnection.findUnique.mockImplementation(async ({ where }: any) => CONNECTIONS[where.id] ?? null);
    prisma.dataConnection.findMany.mockImplementation(async ({ where }: any) => ((where.AND ? where.AND[0] : where).id.in as string[]).map((id) => CONNECTIONS[id]).filter(Boolean));
    prisma.dataImport.findFirst.mockResolvedValue(null);
    prisma.auditEvent.create.mockResolvedValue({});

    tables = { [`${VENTAS}/shop/public`]: ['zz_clientes', 'zz_pedidos'], [`${SOPORTE}/helpdesk/public`]: ['zz_reclamos'] };
    listTables = jest.spyOn(context.module.get(DiscoveryService, { strict: false }), 'listTables').mockImplementation(async (id, database, schema) => {
      return { data: (tables[`${id}/${database}/${schema}`] ?? []).map((name) => ({ name, schema, database, type: 'TABLE' })) } as any;
    });

    logged = [];
    requestLog.length = 0;
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
  });

  afterEach(() => jest.restoreAllMocks());

  const post = (user: TestUser, body: Record<string, unknown>) =>
    request(context.app.getHttpServer()).post(ROUTE).set(authHeader(user.accessToken)).send(body);

  const target = (connectionId: string, database: string | null) => ({ connectionId, database });
  const shopOnly = { sourceMap: { shop: target(VENTAS, 'shop') } };
  /** A query dataset goes by its `source_keys`, so that name is mapped too. */
  const queryShop = { sourceMap: { ...shopOnly.sourceMap, ventas: target(VENTAS, 'shop') } };
  const bothSources = { sourceMap: { shop: target(VENTAS, 'shop'), helpdesk: target(SOPORTE, 'helpdesk') } };

  const createData = () => context.prismaMock.semanticModel.create.mock.calls[0][0].data;
  const elementRows = (): any[] => context.prismaMock.semanticModelElement.createMany.mock.calls.flatMap(([args]: any) => args.data);
  const audits = () => context.prismaMock.auditEvent.create.mock.calls.map(([args]: any) => args.data);

  const expectNothingWritten = () => {
    expect(context.prismaMock.$transaction).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModel.create).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModel.update).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModelSource.create).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModelSource.createMany).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModelElement.create).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModelElement.createMany).not.toHaveBeenCalled();
    expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalled();
  };

  /** Makes the created model readable, so that the export route reads what was stored. */
  const readBack = () => {
    const { sources, ...data } = createData();
    const row = {
      ...createMockSemanticModel({ id: MODEL_ID, name: data.name as string } as any),
      ...JSON.parse(JSON.stringify(data)),
      modelVersion: 1,
      sources: sources.create.map((s: any) => ({
        key: s.key,
        connectionId: s.connection.connect.id,
        databaseName: s.databaseName,
        connection: { name: CONNECTIONS[s.connection.connect.id].name, dbType: 'postgresql' },
      })),
    };
    context.prismaMock.semanticModel.findUnique.mockResolvedValue(row);
    context.prismaMock.semanticModelRun.findFirst.mockResolvedValue(null);
    context.prismaMock.semanticModelRun.findMany.mockResolvedValue([]);
  };

  const exported = async (user: TestUser, spec: '0.1.1' | '0.3', format: 'yaml' | 'json' = 'yaml') => {
    readBack();
    const res = await request(context.app.getHttpServer())
      .get(`/api/semantic-models/${MODEL_ID}/export?format=${format}&spec=${spec}`)
      .set(authHeader(user.accessToken))
      .buffer(true)
      .parse((response, done) => {
        let text = '';
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => done(null, text));
      })
      .expect(200);
    expect(res.headers['x-ossie-schema-valid']).toBe('true');
    return res.body as unknown as string;
  };

  describe('access', () => {
    it('401 without a token, dry run or not', async () => {
      for (const dryRun of [true, false]) {
        await request(context.app.getHttpServer())
          .post(ROUTE)
          .send({ name: 'Tienda', document: twoDatabases(), dryRun, ...bothSources })
          .expect(401);
      }
      expectNothingWritten();
    });

    it.each([
      [['semantic_models:write'], 403],
      [['connections:read'], 403],
      [['semantic_models:read', 'semantic_models:generate', 'connections:write'], 403],
      [['semantic_models:write', 'connections:read'], 200],
    ])('a user with %j gets %i', async (permissions, status) => {
      const user = await createMockViewerUser(context);
      const stored: any = await context.prismaMock.user.findUnique({ where: { id: user.id } });
      stored.userRoles[0].role.rolePermissions = permissions.map((name) => ({ permission: { name } }));
      const res = await post(user, { name: 'Tienda', document: twoDatabases(), dryRun: true, ...bothSources }).expect(status);
      if (status === 403) {
        expect(listTables).not.toHaveBeenCalled();
        await post(user, { name: 'Tienda', document: twoDatabases(), ...bothSources }).expect(403);
        expectNothingWritten();
      } else expect(res.body.data.valid).toBe(true);
    });

    it('a viewer gets 403', async () => {
      await post(await createMockViewerUser(context), { name: 'Tienda', document: twoDatabases(), dryRun: true }).expect(403);
      expectNothingWritten();
    });

    it('400 on a bad envelope', async () => {
      const user = await createMockContributorUser(context);
      const document = twoDatabases();
      await post(user, { document }).expect(400);
      await post(user, { name: '', document }).expect(400);
      await post(user, { name: 'Tienda' }).expect(400);
      await post(user, { name: 'Tienda', document, sourceMap: { shop: 'ventas' } }).expect(400);
      await post(user, { name: 'Tienda', document, sourceMap: { shop: { connectionId: VENTAS } } }).expect(400);
      const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`db${i}`, target(`11111111-1111-4111-8111-${String(i).padStart(12, '0')}`, null)]));
      await post(user, { name: 'Tienda', document, sourceMap: many }).expect(400);
      expectNothingWritten();
    });
  });

  describe('a dry run and a failed check write nothing', () => {
    it('a dry run answers 200, lists only, and writes no model, source, element or audit row', async () => {
      const user = await createMockContributorUser(context);
      const res = await post(user, { name: 'Tienda', document: twoDatabases(), dryRun: true, ...bothSources }).expect(200);
      expect(res.body.data).toMatchObject({
        dryRun: true,
        valid: true,
        problems: [],
        counts: { dataset: 3, field: 6, relationship: 0, metric: 0 },
        sources: { status: 'checked', checked: 3, missing: [] },
        semanticModel: null,
      });
      expect(listTables).toHaveBeenCalledTimes(2);
      expectNothingWritten();
    });

    const failures: [string, () => Record<string, unknown>, number, string][] = [
      ['text that is not YAML', () => ({ document: 'semantic_model: [unclosed' }), 422, 'IMPORT_UNREADABLE'],
      ['another Ossie version', () => ({ document: { version: '0.2.0', semantic_model: [] } }), 422, 'OSSIE_VERSION_UNSUPPORTED'],
      ['no dataset', () => ({ document: model([]), ...bothSources }), 422, 'IMPORT_INVALID'],
      ['a source without a connection', () => ({ document: twoDatabases(), ...shopOnly }), 422, 'IMPORT_SOURCE_UNMAPPED'],
      [
        'one name over two databases',
        () => ({
          document: model([
            table('a', 'shop.public.zz_clientes', ['id'], { custom_extensions: knecta({ source_key: 'ventas' }) }),
            table('b', 'helpdesk.public.zz_reclamos', ['id'], { custom_extensions: knecta({ source_key: 'ventas' }) }),
          ]),
          sourceMap: { ventas: target(VENTAS, 'shop') },
        }),
        422,
        'SOURCE_SEVERAL_DATABASES',
      ],
      ['a connection never tested', () => ({ document: twoDatabases(), sourceMap: { ...shopOnly.sourceMap, helpdesk: target(UNTESTED, 'helpdesk') } }), 422, 'SOURCE_NOT_DISCOVERABLE'],
      ['an unknown connection', () => ({ document: twoDatabases(), sourceMap: { ...shopOnly.sourceMap, helpdesk: target(UNKNOWN, 'helpdesk') } }), 404, 'NOT_FOUND'],
      ['a query that writes', () => ({ document: withQuery('WITH x AS (DELETE FROM public.zz_pedidos RETURNING *) SELECT pedido_id, cliente_id FROM x'), ...queryShop }), 422, 'IMPORT_INVALID'],
      ['a query over a table that is not there', () => ({ document: withQuery('SELECT pedido_id, cliente_id FROM public.zz_perdida'), ...queryShop }), 422, 'IMPORT_INVALID'],
    ];

    it.each(failures)('%s creates nothing', async (_label, body, status, code) => {
      const user = await createMockContributorUser(context);
      const res = await post(user, { name: 'Tienda', ...body() }).expect(status);
      expect(res.body.code).toBe(code);
      expectNothingWritten();
      expect(logged.join('\n')).not.toMatch(PRIVATE);
      expect(requestLog.join('\n')).not.toMatch(PRIVATE);
    });

    it('a name in use, in any letter case and on a dry run, creates nothing', async () => {
      const user = await createMockContributorUser(context);
      context.prismaMock.semanticModel.findMany.mockResolvedValue([{ name: 'Tienda Año ' }]);
      for (const dryRun of [true, false]) {
        const res = await post(user, { name: '  TIENDA AÑO', document: 'semantic_model: [unclosed', dryRun }).expect(409);
        expect(res.body.code).toBe('SEMANTIC_MODEL_NAME_TAKEN');
      }
      expectNothingWritten();
    });

    it('names the dataset of each source without a connection, on a dry run too', async () => {
      const user = await createMockContributorUser(context);
      const res = await post(user, { name: 'Tienda', document: twoDatabases(), dryRun: true, ...shopOnly }).expect(422);
      expect(res.body.details).toEqual({
        unmapped: [{ dataset: 'reclamos', source: 'helpdesk.public.zz_reclamos' }],
        names: [{ name: 'helpdesk', databases: ['helpdesk'], datasets: ['reclamos'] }],
        unnamed: [],
      });
    });

    it('a query over a missing table blocks and names the dataset, not the query', async () => {
      const user = await createMockContributorUser(context);
      const document = withQuery('SELECT pedido_id, cliente_id FROM public.zz_perdida');
      const dry = await post(user, { name: 'Tienda', document, dryRun: true, ...queryShop }).expect(200);
      expect(dry.body.data).toMatchObject({
        valid: false,
        counts: null,
        problems: [{ code: 'QUERY_TABLE_NOT_FOUND', element: { kind: 'dataset', key: 'abiertos' } }],
      });
      expect(dry.body.data.problems[0].message).toContain('"abiertos"');
      expect(JSON.stringify(dry.body)).not.toContain('SELECT');
      const res = await post(user, { name: 'Tienda', document, ...queryShop }).expect(422);
      expect(res.body.details.problems).toEqual(dry.body.data.problems);
      expect(JSON.stringify(res.body)).not.toContain('SELECT');
      expectNothingWritten();
    });

    it('a missing table of a table dataset is a warning, and the model is created', async () => {
      const user = await createMockContributorUser(context);
      tables[`${SOPORTE}/helpdesk/public`] = [];
      const res = await post(user, { name: 'Tienda', document: twoDatabases(), ...bothSources }).expect(201);
      expect(res.body.data).toMatchObject({ valid: true, semanticModel: { id: MODEL_ID } });
      expect(res.body.data.warnings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'SOURCE_NOT_FOUND', element: { kind: 'dataset', key: 'reclamos' } })]),
      );
      expect(res.body.data.sources.missing.map((m: any) => m.dataset)).toEqual(['reclamos']);
      expect(audits()[0].meta).toMatchObject({ sourcesMissing: 1 });
    });
  });

  describe('round trip', () => {
    const kitMapping = {
      // The tables name a database; the query dataset names a source key
      sourceMap: { adventureworks: target(KIT_CONNECTION, 'adventureworks'), 'adventure-works': target(KIT_CONNECTION, 'adventureworks') },
    };

    const listKit = () => {
      tables[`${KIT_CONNECTION}/adventureworks/main`] = parse(KIT)
        .semantic_model[0].datasets.map((d: any) => d.source)
        .filter((s: string) => /^adventureworks\.main\./.test(s))
        .map((s: string) => s.split('.')[2]);
    };

    /** One key per element of a document, counted from the file itself. */
    const elementsOf = (doc: any) => {
      const m = doc.semantic_model[0];
      return [
        ...m.datasets.map((d: any) => `dataset:${d.name}`),
        ...m.datasets.flatMap((d: any) => d.fields.map((f: any) => `field:${d.name}.${f.name}`)),
        ...(m.relationships ?? []).map((r: any) => `relationship:${r.name}`),
        ...(m.metrics ?? []).map((x: any) => `metric:${x.name}`),
      ].sort();
    };

    it('the example kit (0.1.1) is created with one needs_review row per element and exports as the file', async () => {
      const user = await createMockContributorUser(context);
      listKit();
      const file = parse(KIT);
      const res = await post(user, { name: 'Adventure Works', document: KIT, ...kitMapping }).expect(201);
      expect(res.body.data).toMatchObject({
        valid: true,
        fixedIssues: [],
        databasesChanged: [],
        specVersion: '0.1.1',
        lossy: [],
        sources: { status: 'checked', missing: [], unchecked: [] },
        modelSources: [{ key: 'adventure-works', connectionId: KIT_CONNECTION, databaseName: 'adventureworks' }],
      });
      expect(res.body.data.counts).toMatchObject({ dataset: 14, relationship: 12, metric: 12 }); // 13 tables and one query

      const rows = elementRows();
      expect(rows.map((r) => `${r.kind}:${r.key}`).sort()).toEqual(elementsOf(file));
      expect(new Set(rows.map((r) => `${r.semanticModelId}|${r.origin}|${r.reviewStatus}|${r.checkStatus}`))).toEqual(
        new Set([`${MODEL_ID}|imported|needs_review|not_checked`]),
      );

      expect(canonical(parse(await exported(user, '0.1.1')))).toEqual(canonical(file));
      // The create and the export of a real file leave no query, table or description behind
      for (const text of [JSON.stringify(audits()), logged.join('\n'), requestLog.join('\n')]) expect(text).not.toMatch(PRIVATE);
    });

    it('the kit as a 0.3 file exports in 0.3 as it was, and as the same rows', async () => {
      const user = await createMockContributorUser(context);
      listKit();
      const source = { key: 'adventure-works', connectionId: KIT_CONNECTION, databaseName: 'adventureworks' };
      const file = exportToOssie03(parse(KIT), [source]).document as any;
      expect(file.version).toBe('0.3.0.dev0');
      const res = await post(user, { name: 'Adventure Works', document: jsYaml.dump(file), ...kitMapping }).expect(201);
      expect(res.body.data).toMatchObject({ valid: true, specVersion: '0.3.0.dev0', lossy: [], databasesChanged: [] });
      expect(elementRows().map((r) => `${r.kind}:${r.key}`).sort()).toEqual(elementsOf(parse(KIT)));
      expect(canonical(parse(await exported(user, '0.3')))).toEqual(canonical(JSON.parse(JSON.stringify(file))));
    });

    it('a JSON 0.1.1 file over two connections that states its keys comes back as it was', async () => {
      const user = await createMockContributorUser(context);
      const file: any = twoDatabases();
      file.semantic_model[0].datasets.forEach((d: any, i: number) => (d.custom_extensions = knecta({ source_key: i < 2 ? 'tienda-db' : 'mesa-ayuda' })));
      const res = await post(user, {
        name: 'Tienda',
        document: JSON.stringify(file),
        format: 'json',
        sourceMap: { 'tienda-db': target(VENTAS, 'shop'), 'mesa-ayuda': target(SOPORTE, 'helpdesk') },
      }).expect(201);
      expect(res.body.data.modelSources.map((s: any) => s.key)).toEqual(['tienda-db', 'mesa-ayuda']);
      expect(canonical(JSON.parse(await exported(user, '0.1.1', 'json')))).toEqual(canonical(file));
    });

    it('the only change to a file with defaults left out is the documented one', async () => {
      const user = await createMockContributorUser(context);
      const file: any = twoDatabases();
      delete file.version;
      delete file.semantic_model[0].datasets[0].ai_context;
      const res = await post(user, { name: 'Tienda', document: file, ...bothSources }).expect(201);
      expect(res.body.data.normalization.versionAdded).toBe(true);
      expect(res.body.data.fixedIssues).toHaveLength(1);
      const out = parse(await exported(user, '0.1.1'));
      const expected: any = JSON.parse(JSON.stringify(file));
      expected.version = '0.1.1';
      expected.semantic_model[0].datasets[0].ai_context = { synonyms: [] };
      // Two connections: each dataset now says which source it is
      expected.semantic_model[0].datasets.forEach((d: any, i: number) => (d.custom_extensions = knecta({ source_key: i < 2 ? 'ventas' : 'soporte' })));
      expect(canonical(out)).toEqual(canonical(expected));
    });
  });

  describe('sources', () => {
    it('two databases of one file on two connections: two sources, each table looked up on its own', async () => {
      const user = await createMockContributorUser(context);
      const res = await post(user, { name: 'Tienda', document: twoDatabases(), ...bothSources }).expect(201);
      expect(res.body.data.modelSources).toEqual([
        { key: 'ventas', connectionId: VENTAS, connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'shop' },
        { key: 'soporte', connectionId: SOPORTE, connectionName: 'Soporte', dbType: 'postgresql', databaseName: 'helpdesk' },
      ]);
      expect(res.body.data.sourceMapping).toEqual([
        { dataset: 'clientes', sourceKey: 'ventas' },
        { dataset: 'pedidos', sourceKey: 'ventas' },
        { dataset: 'reclamos', sourceKey: 'soporte' },
      ]);
      expect(listTables.mock.calls.sort()).toEqual([
        [VENTAS, 'shop', 'public'],
        [SOPORTE, 'helpdesk', 'public'],
      ].sort());
      expect(createData()).toMatchObject({ connectionId: VENTAS, databaseName: 'shop' });
      expect(createData().sources.create.map((s: any) => [s.key, s.connection.connect.id, s.databaseName, s.position])).toEqual([
        ['ventas', VENTAS, 'shop', 0],
        ['soporte', SOPORTE, 'helpdesk', 1],
      ]);
      expect(audits()[0].meta.connectionIds).toEqual([VENTAS, SOPORTE]);
    });

    it('another database rewrites the table sources and leaves the query text as it is', async () => {
      const user = await createMockContributorUser(context);
      tables[`${VENTAS}/shop_prod/public`] = ['zz_clientes', 'zz_pedidos'];
      const res = await post(user, { name: 'Tienda', document: withQuery(), sourceMap: { shop: target(VENTAS, 'shop_prod'), ventas: target(VENTAS, 'shop_prod') } }).expect(201);
      expect(res.body.data).toMatchObject({
        valid: true,
        databasesChanged: [{ from: 'shop', to: 'shop_prod', datasets: 2 }],
        sources: { status: 'checked', missing: [] },
        modelSources: [{ key: 'ventas', databaseName: 'shop_prod' }],
      });
      expect(createData().model.semantic_model[0].datasets.map((d: any) => d.source)).toEqual([
        'shop_prod.public.zz_clientes',
        'shop_prod.public.zz_pedidos',
        QUERY,
      ]);
      expect(listTables.mock.calls.every(([, database]) => database === 'shop_prod')).toBe(true);
    });

    it('a null database keeps the databases the document names', async () => {
      const user = await createMockContributorUser(context);
      const res = await post(user, { name: 'Tienda', document: twoDatabases(), sourceMap: { shop: target(VENTAS, null), HelpDesk: target(SOPORTE, null) } }).expect(201);
      expect(res.body.data).toMatchObject({ databasesChanged: [], sources: { status: 'checked', missing: [] } });
      expect(createData().sources.create.map((s: any) => s.databaseName)).toEqual([null, null]);
      expect(createData().model.semantic_model[0].datasets.map((d: any) => d.source)).toEqual(twoDatabases().semantic_model[0].datasets.map((d: any) => d.source));
    });
  });

  describe('audit and logs', () => {
    it('hold ids, codes and counts: no query, table, database or description', async () => {
      const user = await createMockContributorUser(context);
      const document = withQuery();
      await post(user, { name: 'Tienda', document, dryRun: true, ...queryShop }).expect(200);
      expect(audits()).toEqual([]);
      tables[`${VENTAS}/shop/public`] = ['zz_pedidos']; // a warning on the way
      await post(user, { name: 'Tienda', document, ...queryShop }).expect(201);

      expect(audits()).toEqual([
        {
          actorUserId: user.id,
          action: 'semantic_model.created_from_file',
          targetType: 'semantic_model',
          targetId: MODEL_ID,
          meta: {
            semanticModelId: MODEL_ID,
            format: 'object',
            specVersion: '0.1.1',
            lossyMappings: 0,
            perKind: { dataset: 3, field: 6, relationship: 0, metric: 0 },
            connectionIds: [VENTAS],
            warnings: expect.any(Number),
            sourcesMissing: 1,
            sourceCheck: 'checked',
            databasesChanged: 0,
          },
        },
      ]);
      expect(logged.some((line) => line.includes(MODEL_ID))).toBe(true);
      expect(requestLog.length).toBeGreaterThan(0);
      for (const text of [JSON.stringify(audits()), logged.join('\n'), requestLog.join('\n')]) expect(text).not.toMatch(PRIVATE);
    });
  });
});
