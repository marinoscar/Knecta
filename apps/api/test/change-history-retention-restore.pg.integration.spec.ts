/**
 * CH.17 (#1178): retention, then restore, on one semantic model, on a real
 * PostgreSQL. The application writes the history through its routes, the
 * retention job deletes what is older than `changeHistory.retentionDays`, and
 * the whole model and one element come back from versions that are left.
 *
 * Runs only when CHANGE_HISTORY_IT_DATABASE names a throwaway database with
 * all migrations applied: the retention job deletes across the whole tables.
 */
import { randomUUID } from 'crypto';
import type { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { ApiClient, bootRealApp, openClient, pgSettings, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { stableJson } from '../src/semantic-models/elements/element-document';
import { loadState } from '../src/change-history/change-store';
import { documentFromState } from '../src/change-history/model-state';
import { stateHash } from '../src/change-history/rebuild';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 30;
const expr = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
const field = (name: string, type: string) => {
  const out: Record<string, any> = { name, expression: expr(name), description: `The ${name}` };
  setKnectaValues(out, { data_type: type });
  return out;
};

function salesModel(): any {
  const raw = {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'sales',
        description: 'Sales of the shop',
        datasets: [
          {
            name: 'orders',
            source: `${database}.ventas_retencion.orders`,
            primary_key: ['order_id'],
            fields: [field('order_id', 'integer'), field('amount', 'integer')],
          },
        ],
        metrics: [
          { name: 'revenue', expression: expr('SUM(orders.amount)'), description: 'Revenue' },
          { name: 'order_count', expression: expr('COUNT(orders.order_id)'), description: 'Orders' },
        ],
      },
    ],
  };
  validateAndFixModel(raw as any);
  return checkOssieDocument(raw).document;
}

const WAREHOUSE = `
  DROP SCHEMA IF EXISTS ventas_retencion CASCADE;
  CREATE SCHEMA ventas_retencion;
  CREATE TABLE ventas_retencion.orders (order_id INTEGER PRIMARY KEY, amount INTEGER);
  INSERT INTO ventas_retencion.orders VALUES (1, 10), (2, 20);`;

describeIfDb('Retention, then restore (PostgreSQL integration, #1178)', () => {
  jest.setTimeout(180_000);
  let real: RealApp;
  let client: Client;
  let db: PrismaClient;
  let http: ApiClient;
  let token: string;
  let userId: string;
  let connectionId: string;

  const provider = (path: string, name: string) => real.module.get(require(path)[name], { strict: false }) as any;

  beforeAll(async () => {
    seedDatabase(database!);
    useEnvironment(database!, {});
    client = await openClient(database!);
    await client.query(WAREHOUSE);
    real = await bootRealApp();
    db = provider('../src/prisma/prisma.service', 'PrismaService');
    const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
    const user = await db.user.create({
      data: { email: `ch1178-${randomUUID()}@example.test`, displayName: 'Valeria Quesada', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    userId = user.id;
    token = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;
    http = new ApiClient(real.app);
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    connectionId = (
      await db.dataConnection.create({
        data: {
          name: `ch1178-${randomUUID()}`,
          dbType: 'postgresql',
          host: pgSettings.host,
          port: pgSettings.port,
          databaseName: database,
          username: pgSettings.user,
          encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
          lastTestedAt: new Date(),
          lastTestResult: true,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (db && connectionId) {
      // Other specs share this database: the default retention again
      await http.send('patch', '/api/system-settings', { token, body: { changeHistory: { retentionDays: 365 } } });
      await db.semanticModel.deleteMany({ where: { connectionId } });
      await db.dataConnection.deleteMany({ where: { id: connectionId } });
      await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
      await db.user.deleteMany({ where: { id: userId } });
    }
    await real?.close();
    await client?.query('DROP SCHEMA IF EXISTS ventas_retencion CASCADE');
    await client?.end();
  });

  it('deletes the old versions and restores the model and one element from the ones left', async () => {
    const { id } = await db.semanticModel.create({
      data: {
        name: `ch1178-${randomUUID()}`,
        connectionId,
        databaseName: database!,
        sources: { create: { connectionId, databaseName: database!, key: 'shop', position: 0 } },
        status: 'ready',
        model: salesModel(),
        modelVersion: 1,
        createdByUserId: userId,
      },
    });
    const base = `/api/semantic-models/${id}`;
    const get = async (path: string) => {
      const res = await http.send('get', `${base}/${path}`, { token });
      return { status: res.status, body: res.body as any };
    };
    const stored = () => db.semanticModel.findUniqueOrThrow({ where: { id } });
    const version = async () => (await stored()).modelVersion;
    const plain = (value: unknown) => JSON.parse(stableJson(JSON.parse(JSON.stringify(value))));
    const metric = async (name: string) => ((await stored()).model as any).semantic_model[0].metrics.find((m: any) => m.name === name);
    const write = async (method: 'post' | 'put', path: string, body: unknown) => {
      const res = await http.send(method, `${base}/${path}`, { token, body, headers: { 'If-Match': String(await version()) } });
      if (res.status >= 300) throw new Error(`${method} ${path} answered ${res.status}: ${res.text}`);
      return res.body.data;
    };
    const edit = async (name: string, expression: string, description: string) => {
      const row = await db.semanticModelElement.findUniqueOrThrow({ where: { semanticModelId_kind_key: { semanticModelId: id, kind: 'metric', key: name } } });
      await write('put', `elements/${row.id}`, { fragment: { name, expression: expr(expression), description } });
    };

    // Versions 1 (the first read) to 6
    expect((await get('history')).status).toBe(200);
    await edit('revenue', 'SUM(orders.amount) + 1', 'Second');
    await edit('revenue', 'SUM(orders.amount) + 2', 'Third');
    const third = { version: await version(), document: plain((await stored()).model) };
    await edit('revenue', 'SUM(orders.amount) + 3', 'Fourth');
    const revenueFourth = plain(await metric('revenue'));
    await edit('order_count', 'COUNT(DISTINCT orders.order_id)', 'Different orders');
    const fifth = await version();
    await edit('revenue', 'SUM(orders.amount) + 4', 'Sixth');
    expect([third.version, fifth, await version()]).toEqual([3, 5, 6]);

    // A person keeps version 3; versions 1 to 4 become older than the retention
    const pin = await http.send('put', `${base}/history/${third.version}/pin`, { token, body: { name: 'Cierre de Rodrigo' } });
    expect(pin.status).toBe(200);
    const set = await http.send('patch', '/api/system-settings', { token, body: { changeHistory: { retentionDays: RETENTION_DAYS } } });
    expect(set.status).toBe(200);
    await db.changeVersion.updateMany({ where: { semanticModelId: id, version: { lte: 4 } }, data: { createdAt: new Date(Date.now() - (RETENTION_DAYS + 10) * DAY_MS) } });

    const result = await provider('../src/change-history/retention/change-history-retention.service', 'ChangeHistoryRetentionService').purgeExpired();
    expect(result).toMatchObject({ status: 'completed', retentionDays: RETENTION_DAYS, failed: 0 });

    // What is left: the kept version and the recent ones, each rebuilt to what it recorded
    const left = await db.changeVersion.findMany({ where: { semanticModelId: id }, orderBy: { version: 'asc' } });
    expect(left.map((v) => v.version)).toEqual([3, 5, 6]);
    for (const v of left) expect(stateHash(await loadState(db, { semanticModelId: id }, v.version))).toBe(v.stateHash);
    expect(plain(documentFromState(await loadState(db, { semanticModelId: id }, third.version)))).toEqual(third.document);
    const list = await get('history');
    expect(list.body.data.items.map((v: any) => v.version)).toEqual([6, 5, 3]);
    expect(list.body.data.retentionDays).toBe(RETENTION_DAYS);
    expect(await get('history/4')).toMatchObject({ status: 404, body: { code: 'HISTORY_VERSION_NOT_FOUND' } });
    const gone = await http.send('post', `${base}/history/4/restore`, { token, body: {}, headers: { 'If-Match': '6' } });
    expect({ status: gone.status, body: gone.body }).toMatchObject({ status: 404, body: { code: 'HISTORY_VERSION_NOT_FOUND' } });

    // The whole model, to the kept version
    const whole = await write('post', `history/${third.version}/restore`, {});
    expect(whole.version).toBe(7);
    expect(plain((await stored()).model)).toEqual(third.document);

    // One element, from a recent version that stood on deleted ones: `revenue` as it was in version 5
    const changed = await get(`history/${fifth}`);
    expect(changed.status).toBe(200);
    const revenue = (await get('history/6')).body.data.items.find((item: any) => item.key === 'revenue');
    const one = await write('post', `history/${fifth}/elements/${revenue.lineageId}/restore`, {});
    expect(one.version).toBe(8);
    expect(plain(await metric('revenue'))).toEqual(revenueFourth);
    expect(await metric('order_count')).toMatchObject({ description: 'Orders' });
  });
});
