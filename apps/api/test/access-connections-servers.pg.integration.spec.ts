/**
 * Access to a connection is read on every request (ACC.4, #1378): after the
 * catalog has cached a listing, and between two API processes on one database.
 * A grant or its removal through one holds on the other at once.
 *
 * Opt-in: runs only with ACCESS_CONTROL_IT=1. The connection to PostgreSQL
 * comes from the AUTH_E2E_PG_* variables (default postgres/postgres on
 * 127.0.0.1:5432); the user needs CREATEDB.
 */
import { randomUUID } from 'crypto';
import { describeAccessPg } from './helpers/access-pg.helper';
import { bootConnectionsApp, connectionNotFound, dropDatabases, memoryStorage, prepareDatabase, type ConnectionsApp, type Person } from './helpers/access-connections.helper';

const DB = 'knecta_access_servers';

jest.setTimeout(60_000);

describeAccessPg('Access to a connection with a cached catalog and two API processes, on PostgreSQL', () => {
  let one: ConnectionsApp;
  let two: ConnectionsApp;
  let admin: Person;
  let owner: Person;

  beforeAll(async () => {
    await prepareDatabase(DB);
    const storage = memoryStorage();
    one = await bootConnectionsApp(DB, storage);
    two = await bootConnectionsApp(DB, storage);
    admin = await one.person('Valentina Cisneros', 'admin');
    owner = await one.person('Santiago Peralta');
  }, 300_000);

  afterAll(async () => {
    // In the reverse order of the start: each captures the output
    await two?.close();
    await one?.close();
    await dropDatabases(DB);
  }, 60_000);

  const data = (res: { body: any }) => res.body.data ?? res.body;
  const reads = (id: string) => [
    `connections/${id}`,
    `connections/${id}/databases`,
    `connections/${id}/databases/${one.warehouse}/schemas/public/tables`,
    `catalog/connections/${id}/tree`,
    `catalog/connections/${id}/tree?database=${one.warehouse}`,
    `catalog/tables?connectionIds=${id}&q=ped`,
    `catalog/tables/columns?connectionId=${id}&database=${one.warehouse}&schema=public&table=pedidos`,
  ];
  const statuses = async (server: ConnectionsApp, person: Person, id: string) => {
    const answered: number[] = [];
    for (const path of reads(id)) answered.push((await server.api.send('get', `/api/${path}`, { token: person.token })).status);
    return answered;
  };
  const all = (status: number) => reads('x').map(() => status);

  it('gives nothing of a cached listing to a person without access, and nothing more once access is taken away', async () => {
    const connection = await one.connection(owner);
    const granted = await one.person('Ximena Robledo');
    const stranger = await one.person('Emiliano Zárate');
    const grant = await one.grant(connection, { kind: 'user', id: granted.id });

    expect(await statuses(one, owner, connection)).toEqual(all(200));
    expect(await statuses(one, granted, connection)).toEqual(all(200));
    expect(await statuses(one, stranger, connection)).toEqual(all(404));
    const cached = await one.api.send('get', `/api/catalog/tables?connectionIds=${connection}&q=ped`, { token: stranger.token });
    expect(cached.body.message).toBe(connectionNotFound(connection));
    expect(JSON.stringify(cached.body)).not.toContain('pedidos');

    await one.prisma.accessGrant.delete({ where: { id: grant } });
    expect(await statuses(one, granted, connection)).toEqual(all(404));
    expect(data(await one.api.send('get', '/api/catalog/connections', { token: granted.token }))).toEqual([]);
  });

  it('counts in a search only the connections asked for by a person who may use them', async () => {
    const open = await one.connection(owner);
    const hidden = await one.connection(owner);
    const person = await one.person('Regina Salcedo');
    await one.grant(open, { kind: 'user', id: person.id });
    const search = async (who: Person, ids: string[]) =>
      data(await one.api.send('get', `/api/catalog/tables?${ids.map((id) => `connectionIds=${id}`).join('&')}&q=ped`, { token: who.token }));

    expect(await search(admin, [open, hidden])).toMatchObject({ total: 2, partial: [] });
    const own = await search(person, [open]);
    expect(own).toMatchObject({ total: 1, totalIsExact: true, partial: [], hasMore: false });
    expect(JSON.stringify(own)).not.toContain(hidden);
  });

  const share = (server: ConnectionsApp, connection: string, subject: unknown) =>
    server.api.send('put', `/api/connections/${connection}/access`, { token: owner.token, body: { subject, level: 'use' } });
  const unshare = async (server: ConnectionsApp, connection: string) => {
    const { id } = await server.prisma.accessGrant.findFirstOrThrow({ where: { connectionId: connection } });
    return server.api.send('delete', `/api/connections/${connection}/access/${id}`, { token: owner.token });
  };

  it.each(['person', 'group', 'everyone'] as const)('holds a grant to a %s, and its removal, on the other process at once', async (kind) => {
    const connection = await one.connection(owner);
    const reader = await one.person('Joaquín Ibáñez');
    const subject =
      kind === 'person' ? { kind: 'user', id: reader.id } : kind === 'group' ? { kind: 'group', id: await one.group('Finanzas', [reader]) } : { kind: 'everyone' };
    expect(await statuses(two, reader, connection)).toEqual(all(404));

    expect((await share(one, connection, subject)).status).toBe(200);
    expect(await statuses(two, reader, connection)).toEqual(all(200));
    expect(await statuses(one, reader, connection)).toEqual(all(200));

    expect((await unshare(two, connection)).status).toBe(204);
    expect(await statuses(one, reader, connection)).toEqual(all(404));
    expect(await statuses(two, reader, connection)).toEqual(all(404));
  });

  it('holds the leaving of a group, done through one process, on the other at once', async () => {
    const connection = await one.connection(owner);
    const member = await one.person('Renata Olmedo');
    const group = await one.group('Operaciones', [member]);
    await one.grant(connection, { kind: 'group', id: group });
    expect(await statuses(two, member, connection)).toEqual(all(200));

    const removed = await one.api.send('put', `/api/groups/${group}/members`, { token: admin.token, body: { memberIds: [] } });
    expect([200, 204]).toContain(removed.status);
    expect(await statuses(two, member, connection)).toEqual(all(404));
  });

  it('holds a change of owner, done through one process, on the other at once', async () => {
    const connection = await one.connection(owner);
    const next = await one.person('Fernanda Lizárraga');
    expect((await one.api.send('put', `/api/connections/${connection}/access/owner`, { token: admin.token, body: { userId: next.id } })).status).toBe(200);
    expect(await statuses(two, next, connection)).toEqual(all(200));
    expect(await statuses(two, owner, connection)).toEqual(all(404));
  });

  it('starts a connection that does not exist as unknown on both, then lets neither cache that answer', async () => {
    const id = randomUUID();
    const reader = await one.person('Camila Ordóñez');
    expect(await statuses(one, reader, id)).toEqual(all(404));
    await one.connection(reader, `Nueva-${id}`, { id });
    expect(await statuses(two, reader, id)).toEqual(all(200));
    expect(await statuses(one, reader, id)).toEqual(all(200));
  });
});
