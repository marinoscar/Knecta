/**
 * Access control on the query history of a connection (#1378, #1349): who sees
 * and turns its switch, who gets the usage of its tables, and what a draft of
 * the wizard tells of it, over real HTTP on a real PostgreSQL. The history
 * comes through the Snowflake driver over a fake SDK. The status of each route
 * for each person is in access-connections.pg.integration.spec.ts.
 *
 * Opt-in: runs only with ACCESS_CONTROL_IT=1. The connection to PostgreSQL
 * comes from the AUTH_E2E_PG_* variables (default postgres/postgres on
 * 127.0.0.1:5432); the user needs CREATEDB.
 */
import { randomUUID } from 'crypto';
import { bootConnectionsApp, comparable, dropDatabases, prepareDatabase, type ConnectionsApp, type Person } from './helpers/access-connections.helper';
import { describeAccessPg } from './helpers/access-pg.helper';
import { warehouse } from './helpers/fake-query-history';

jest.mock('snowflake-sdk', () => require('./helpers/fake-query-history').fakeSnowflakeSdk);

const DB = 'knecta_access_query_history';
const LEFT_OUT = 'ETL_NOCHE';
const ON = { enabled: true, days: 30, excludeLogins: [LEFT_OUT] };

describeAccessPg('Query history under access control, on PostgreSQL', () => {
  let app: ConnectionsApp;
  let admin: Person;
  let owner: Person;

  beforeAll(async () => {
    await prepareDatabase(DB);
    app = await bootConnectionsApp(DB);
    admin = await app.person('Valentina Cisneros', 'admin');
    owner = await app.person('Santiago Peralta');
    const body = { semanticModel: { evidence: { queryHistory: { enabled: true } } } };
    expect((await app.api.send('patch', '/api/system-settings', { token: admin.token, body })).status).toBe(200);
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await dropDatabases(DB);
  }, 60_000);

  beforeEach(() => {
    warehouse.reset();
    warehouse.past = [
      { endedAt: Date.now() - 3 * 3_600_000, user: 'MARA_QUIROS', db: 'SALES', schema: 'PUBLIC', tag: null, status: 'SUCCESS', text: 'select * from orders' },
    ];
  });

  /** A Snowflake connection of `owner` with its history on, and a person who may use it. */
  async function scene(role = 'contributor') {
    const connection = await app.connection(owner, `Nieve-${randomUUID()}`, {
      dbType: 'snowflake', host: 'x', port: 443, databaseName: 'SALES', username: 'knecta_reader', options: { account: 'acme', warehouse: 'WH', role: 'knecta_role' },
    });
    await app.prisma.connectionQueryHistory.create({ data: { connectionId: connection, ...ON } });
    const person = await app.person('Ximena Robledo', role);
    const grant = await app.grant(connection, { kind: 'user', id: person.id });
    return { connection, person, grant };
  }
  const settings = (id: string, who: Person) => app.api.send('get', `/api/connections/${id}/query-history`, { token: who.token });
  const usage = (id: string, who: Person) => app.api.send('get', `/api/catalog/usage?connectionId=${id}`, { token: who.token });
  const hits = () => app.prisma.rateLimitWindow.aggregate({ where: { limiter: 'catalog.usage' }, _sum: { hits: true } });

  it('shows the logins that are left out to the owner and administrators only', async () => {
    const { connection, person } = await scene();
    for (const who of [owner, admin]) {
      expect((await settings(connection, who)).body.data).toMatchObject({ access: 'yes', enabled: true, excludeLogins: [LEFT_OUT], summary: { queries: 1, people: 1 } });
    }
    const seen = await settings(connection, person);
    expect(seen.body.data).toMatchObject({ access: 'yes', enabled: true, days: 30, excludeLogins: null, grantSql: null, summary: { queries: 1, people: 1 } });
    expect(JSON.stringify(seen.body)).not.toContain(LEFT_OUT);
  });

  it('tells everybody that a permission is missing, and the statement that names the role to whoever may change the switch', async () => {
    warehouse.noGrant = true;
    const { connection, person } = await scene();
    for (const who of [owner, admin]) {
      expect((await settings(connection, who)).body.data).toMatchObject({ access: 'needs_permission', grantSql: expect.stringContaining('KNECTA_ROLE') });
    }
    const seen = await settings(connection, person);
    expect(seen.body.data).toMatchObject({ access: 'needs_permission', grantSql: null, excludeLogins: null });
    expect(JSON.stringify(seen.body)).not.toMatch(/KNECTA_ROLE/i);
  });

  it('an owner whose role cannot change connections sees neither', async () => {
    warehouse.noGrant = true;
    const { connection, person } = await scene('viewer');
    await app.prisma.accessGrant.deleteMany({ where: { connectionId: connection } });
    await app.prisma.dataConnection.update({ where: { id: connection }, data: { ownerUserId: person.id } });
    expect((await settings(connection, person)).body.data).toMatchObject({ access: 'needs_permission', excludeLogins: null, grantSql: null });
  });

  it('is changed by the owner; "Can use" changes nothing', async () => {
    const { connection, person } = await scene();
    const put = (who: Person) => app.api.send('put', `/api/connections/${connection}/query-history`, { token: who.token, body: { enabled: false, days: 7, excludeLogins: [] } });

    const refused = await put(person);
    expect([refused.status, refused.body.code]).toEqual([403, 'ACCESS_LEVEL_REQUIRED']);
    expect(await app.prisma.connectionQueryHistory.findUniqueOrThrow({ where: { connectionId: connection } })).toMatchObject(ON);

    expect((await put(owner)).body.data).toMatchObject({ enabled: false, days: 7, excludeLogins: [] });
  });

  it('access that was taken away ends at once, also for an answer in memory, and such a request is not counted', async () => {
    const { connection, person, grant } = await scene();
    expect((await usage(connection, person)).body.data).toMatchObject({ status: 'ok', tables: [{ table: 'ORDERS', queries: 1 }] });
    const before = await hits();

    await app.prisma.accessGrant.delete({ where: { id: grant } });

    const unknown = randomUUID();
    for (const send of [usage, settings]) {
      const refused = await send(connection, person);
      expect(refused.status).toBe(404);
      expect(comparable(refused, connection)).toEqual(comparable(await send(unknown, person), unknown));
    }
    for (let i = 0; i < 11; i++) expect((await usage(connection, person)).status).toBe(404);
    expect(await hits()).toEqual(before);
    expect((await usage(connection, owner)).status).toBe(200);
  });

  it('a draft leaves the choice of a lost connection out, and has it again when the person has', async () => {
    const { connection, person, grant } = await scene();
    const other = (await scene()).connection;
    await app.grant(other, { kind: 'user', id: person.id });
    const send = async (method: 'get' | 'post' | 'patch', path = '', body?: object) =>
      (await app.api.send(method, `/api/semantic-models/drafts${path}`, { token: person.token, body })).body.data;
    const { id } = await send('post', '', { connectionIds: [connection, other], queryHistory: { [connection]: false, [other]: true } });

    await app.prisma.accessGrant.delete({ where: { id: grant } });
    const seen = await send('get', `/${id}`);
    expect(seen).toMatchObject({ connectionIds: [other], queryHistory: { [other]: true }, unavailableConnections: 1 });
    expect(JSON.stringify([seen, await send('get')])).not.toContain(connection);

    // The wizard sends back what it was given
    expect((await send('patch', `/${id}`, { queryHistory: { [other]: false } })).queryHistory).toEqual({ [other]: false });
    await app.grant(connection, { kind: 'user', id: person.id });
    expect((await send('get', `/${id}`)).queryHistory).toEqual({ [connection]: false, [other]: false });

    expect((await send('patch', `/${id}`, { connectionIds: [other], queryHistory: {} })).queryHistory).toEqual({});
  });
});
