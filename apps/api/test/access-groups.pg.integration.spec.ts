/**
 * ACC.2 (#1376): the groups API and the search for people to share with, over
 * HTTP on a real PostgreSQL. Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../src/prisma/prisma.service';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase } from './helpers/access-pg.helper';
import { ApiClient, RealApp, bootRealApp, seedDatabase, useEnvironment } from './helpers/auth-pg.helper';

const DB = 'knecta_access_groups';

describeAccessPg('Groups API on PostgreSQL (#1376)', () => {
  let real: RealApp;
  let api: ApiClient;
  let prisma: PrismaService;
  let token: string;
  let adminId: string;

  type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
  const call = (method: Method, path: string, body?: unknown) => api.send(method, `/api${path}`, { token, body });

  async function person(email: string, values: { displayName?: string; providerDisplayName?: string; isActive?: boolean; role?: string } = {}) {
    const { role = 'viewer', ...data } = values;
    const found = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const user = await prisma.user.create({ data: { email, ...data, userRoles: { create: { roleId: found.id } } } });
    return user.id;
  }

  async function create(name: string, memberIds?: string[], description?: string) {
    const res = await call('post', '/groups', { name, memberIds, description });
    expect([res.status, res.body.code]).toEqual([201, undefined]);
    return res.body.data;
  }

  const memberIdsOf = async (groupId: string) =>
    (await prisma.userGroupMember.findMany({ where: { groupId } })).map((m) => m.userId).sort();

  const audits = async (targetId: string) =>
    (await prisma.auditEvent.findMany({ where: { targetType: 'group', targetId }, orderBy: { createdAt: 'asc' } })).map(
      ({ action, actorUserId, meta }) => ({ action, actorUserId, meta: meta as Record<string, any> }),
    );

  const clearGroups = () => prisma.userGroup.deleteMany();

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    real = await bootRealApp();
    api = new ApiClient(real.app);
    prisma = real.module.get(PrismaService);
    adminId = await person('admin@example.com', { displayName: 'Ana Admin', role: 'admin' });
    token = real.module.get(JwtService).sign({ sub: adminId, email: 'admin@example.com', roles: ['admin'] });
  }, 180_000);

  afterAll(async () => {
    await real?.close();
    await dropDatabase(DB);
  });

  it('creates, renames, fills, empties and deletes a group, audited with ids only', async () => {
    const lucia = await person('lucia.herrera@example.com', { displayName: 'Lucía Herrera' });
    const diego = await person('diego.ramos@example.com', { displayName: 'Diego Ramos', isActive: false });

    const made = await create('  Finance  ', [lucia, lucia.toUpperCase()], 'Numbers');
    expect(made).toMatchObject({ name: 'Finance', description: 'Numbers', memberCount: 1, grantCount: 0 });
    const id = made.id;

    const renamed = await call('patch', `/groups/${id}`, { name: 'FINANCE', description: null });
    expect(renamed.body.data).toMatchObject({ name: 'FINANCE', description: null });
    // Nothing differs: no second audit row
    expect((await call('patch', `/groups/${id}`, { name: 'FINANCE' })).status).toBe(200);

    expect((await call('put', `/groups/${id}/members`, { memberIds: [diego] })).body.data.memberCount).toBe(1);
    expect((await call('put', `/groups/${id}/members`, { memberIds: [diego] })).status).toBe(200);
    expect((await call('get', `/groups/${id}`)).body.data.members).toEqual([
      { id: diego, displayName: 'Diego Ramos', email: 'diego.ramos@example.com', role: 'viewer', isActive: false },
    ]);

    expect((await call('put', `/groups/${id}/members`, { memberIds: [] })).body.data).toMatchObject({ memberCount: 0, members: [] });
    expect((await call('delete', `/groups/${id}`)).status).toBe(204);
    expect((await call('get', `/groups/${id}`)).body.code).toBe('GROUP_NOT_FOUND');

    const rows = await audits(id);
    expect(rows).toEqual(
      [
        { action: 'group.created', meta: { memberIds: [lucia] } },
        { action: 'group.updated', meta: { changed: ['name', 'description'] } },
        { action: 'group.members_changed', meta: { added: [diego], removed: [lucia] } },
        { action: 'group.members_changed', meta: { added: [], removed: [diego] } },
        { action: 'group.deleted', meta: { name: 'FINANCE', memberCount: 0, grantCount: 0 } },
      ].map((row) => ({ ...row, actorUserId: adminId })),
    );
    expect(JSON.stringify(rows)).not.toContain('@');
  });

  it('answers 404 GROUP_NOT_FOUND for an unknown group on every route that names one', async () => {
    const at = `/groups/${randomUUID()}`;
    for (const [method, path, body] of [
      ['get', at],
      ['patch', at, { name: 'x' }],
      ['put', `${at}/members`, { memberIds: [] }],
      ['delete', at],
    ] as [Method, string, unknown?][]) {
      const res = await call(method, path, body);
      expect([method, res.status, res.body.code]).toEqual([method, 404, 'GROUP_NOT_FOUND']);
    }
  });

  it('gives a name to one of several requests at once, without regard to case', async () => {
    await clearGroups();
    const names = ['Sales', 'sales', 'SALES', 'SaLeS', ' Sales ', 'sAles'];
    const responses = await Promise.all(names.map((name) => call('post', '/groups', { name })));
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
    expect(responses.filter((r) => r.status === 409).map((r) => r.body.code)).toEqual(Array(5).fill('GROUP_NAME_TAKEN'));
    expect(await prisma.userGroup.count()).toBe(1);
    const winner = responses.find((r) => r.status === 201)!.body.data.id;
    expect((await audits(winner)).map((a) => a.action)).toEqual(['group.created']);

    const other = await create('Marketing');
    const rename = await call('patch', `/groups/${other.id}`, { name: 'sales' });
    expect([rename.status, rename.body.code]).toEqual([409, 'GROUP_NAME_TAKEN']);
    expect((await audits(other.id)).map((a) => a.action)).toEqual(['group.created']);
  });

  it('ends concurrent member replacements as exactly one of the lists', async () => {
    await clearGroups();
    const ids = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => person(`race${n}@example.com`)));
    const { id } = await create('Race', [ids[0]]);
    const lists = [ids.slice(0, 3), ids.slice(3), [ids[1], ids[4]], [ids[2], ids[3], ids[5]]].map((l) => [...l].sort());
    for (let round = 0; round < 5; round++) {
      const responses = await Promise.all(lists.map((memberIds) => call('put', `/groups/${id}/members`, { memberIds })));
      expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(lists).toContainEqual(await memberIdsOf(id));
    }
  });

  it('refuses an unknown person with 422 and changes nothing', async () => {
    await clearGroups();
    const kept = await person('kept@example.com');
    const added = await person('added@example.com');
    const unknown = randomUUID();
    const { id } = await create('Stable', [kept]);

    const put = await call('put', `/groups/${id}/members`, { memberIds: [added, unknown] });
    expect([put.status, put.body.code, put.body.details]).toEqual([422, 'USERS_NOT_FOUND', { userIds: [unknown] }]);
    expect(await memberIdsOf(id)).toEqual([kept]);
    expect((await audits(id)).map((a) => a.action)).toEqual(['group.created']);

    const post = await call('post', '/groups', { name: 'Never', memberIds: [kept, unknown] });
    expect([post.status, post.body.code]).toEqual([422, 'USERS_NOT_FOUND']);
    expect(await prisma.userGroup.count()).toBe(1);

    // 500 is the most a request takes: it passes validation and is looked up
    const most = await call('put', `/groups/${id}/members`, { memberIds: Array.from({ length: 500 }, () => randomUUID()) });
    expect([most.status, most.body.details.userIds.length]).toEqual([422, 500]);
  });

  it('counts the grants of a group and removes them, and only them, with it', async () => {
    await clearGroups();
    const gone = await create('Gone', [adminId]);
    const stays = await create('Stays');
    const connection = await prisma.dataConnection.create({
      data: { name: 'Warehouse', dbType: 'postgresql', host: 'db.example.com', port: 5432, createdByUserId: adminId },
    });
    for (const groupId of [gone.id, stays.id]) {
      await prisma.accessGrant.create({ data: { subject: 'group', groupId, connectionId: connection.id, level: 'use' } });
    }
    expect((await call('get', `/groups/${gone.id}`)).body.data.grantCount).toBe(1);
    expect((await call('get', '/groups')).body.data.items.map((g: any) => g.grantCount)).toEqual([1, 1]);

    expect((await call('delete', `/groups/${gone.id}`)).status).toBe(204);
    expect((await prisma.accessGrant.findMany()).map((g) => g.groupId)).toEqual([stays.id]);
    expect(await prisma.userGroupMember.count({ where: { groupId: gone.id } })).toBe(0);
    expect(await prisma.user.count({ where: { id: adminId } })).toBe(1);
    expect((await audits(gone.id)).at(-1)).toMatchObject({ action: 'group.deleted', meta: { memberCount: 1, grantCount: 1 } });
  });

  it('orders groups and members by name, falls back to the provider name and the email, and shows 5', async () => {
    await clearGroups();
    const ids = [
      await person('zz.first@example.com', { displayName: 'alberto' }),
      await person('n2@example.com', { providerDisplayName: 'Beatriz' }),
      await person('carla.noname@example.com'),
      await person('n4@example.com', { displayName: '', providerDisplayName: 'Daniela' }),
      await person('n5@example.com', { displayName: 'Elena', providerDisplayName: 'Aaron' }),
      await person('n6@example.com', { displayName: 'Fabián' }),
      await person('aa.last@example.com', { displayName: 'Gabriela' }),
    ];
    await create('beta', [...ids].reverse());
    await create('Gamma');
    await create('alpha');

    const page = (await call('get', '/groups')).body.data;
    expect(page.items.map((g: any) => g.name)).toEqual(['alpha', 'beta', 'Gamma']);
    expect(page.items[1].memberCount).toBe(7);
    expect(page.items[1].members).toEqual(
      ['alberto', 'Beatriz', 'carla.noname@example.com', 'Daniela', 'Elena'].map((displayName, i) => ({ id: ids[i], displayName })),
    );
    const detail = (await call('get', `/groups/${page.items[1].id}`)).body.data;
    expect(detail.members.map((m: any) => m.id)).toEqual(ids);

    const second = (await call('get', '/groups?page=2&pageSize=2')).body.data;
    expect([second.items.map((g: any) => g.name), second.total, second.totalPages]).toEqual([['Gamma'], 3, 2]);
    expect((await call('get', '/groups?q=AMM')).body.data.items.map((g: any) => g.name)).toEqual(['Gamma']);
  });

  it('takes %, _ and \\ in the group filter as themselves', async () => {
    await clearGroups();
    for (const name of ['50% off', 'a_b', 'axb', 'back\\slash']) await create(name);
    const found = async (q: string) => (await call('get', `/groups?q=${encodeURIComponent(q)}`)).body.data.items.map((g: any) => g.name);
    expect(await found('%')).toEqual(['50% off']);
    expect(await found('_')).toEqual(['a_b']);
    expect(await found('\\')).toEqual(['back\\slash']);
  });

  describe('search for people and groups', () => {
    const subjects = async (q: string, extra = '') => {
      const res = await call('get', `/access/subjects?q=${encodeURIComponent(q)}${extra}`);
      expect(res.status).toBe(200);
      return res.body.data;
    };
    const names = async (q: string) => (await subjects(q)).map((s: any) => s.name);

    it('finds active people and groups, never a disabled person or an invitation', async () => {
      await clearGroups();
      const active = await person('mateo@example.com', { displayName: 'Quitoa Mateo' });
      await person('quito.off@example.com', { displayName: 'Quito Disabled', isActive: false });
      await prisma.allowedEmail.create({ data: { email: 'quito.invited@example.com' } });
      const nameless = await person('quitob@example.com');
      const { id } = await create('Quitoc team', [active]);

      expect(await subjects('QUITO')).toEqual([
        { kind: 'user', id: active, name: 'Quitoa Mateo', detail: 'mateo@example.com' },
        { kind: 'user', id: nameless, name: 'quitob@example.com', detail: 'quitob@example.com' },
        { kind: 'group', id, name: 'Quitoc team', detail: 1 },
      ]);
      expect(await subjects('quito', '&limit=1')).toHaveLength(1);
      expect(real.output.text).not.toContain('QUITO');
    });

    it('puts names that start with the text first, then by name', async () => {
      await clearGroups();
      await person('o1@example.com', { displayName: 'Anna Lima' });
      await person('lima.z@example.com', { displayName: 'Zoe' });
      await person('o3@example.com', { displayName: 'limacha' });
      await create('Lima office');
      expect(await names('lima')).toEqual(['Lima office', 'limacha', 'Anna Lima', 'Zoe']);
    });

    it('takes %, _ and \\ as themselves', async () => {
      await clearGroups();
      for (const name of ['100% team', '1000 team', 'q_z', 'qxz', 'w\\k']) await create(name);
      expect(await names('0%')).toEqual(['100% team']);
      expect(await names('q_')).toEqual(['q_z']);
      expect(await names('w\\')).toEqual(['w\\k']);
      expect(await names('%%')).toEqual([]);
    });
  });
});
