/**
 * ACC.3 (#1377): the Share API of the three items over HTTP on a real
 * PostgreSQL. Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../src/prisma/prisma.service';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase } from './helpers/access-pg.helper';
import { ApiClient, RealApp, bootRealApp, seedDatabase, useEnvironment } from './helpers/auth-pg.helper';

const DB = 'knecta_access_sharing';

type Method = 'get' | 'put' | 'delete';
type Who = 'admin' | 'owner' | 'ana' | 'bob' | 'carl' | 'viewer' | 'off';

interface Kind {
  type: 'connection' | 'semantic_model' | 'ontology';
  path: string;
  label: string;
  target: string;
  grantKey: 'connectionId' | 'semanticModelId' | 'ontologyId';
  /** The higher of the two levels a grant of this item holds. */
  high: 'use' | 'edit';
  /** The 409 code while it is being deleted. */
  deleting: string | null;
}

const KINDS: Kind[] = [
  { type: 'connection', path: 'connections', label: 'Connection', target: 'data_connection', grantKey: 'connectionId', high: 'use', deleting: null },
  { type: 'semantic_model', path: 'semantic-models', label: 'Semantic model', target: 'semantic_model', grantKey: 'semanticModelId', high: 'edit', deleting: 'SEMANTIC_MODEL_DELETING' },
  { type: 'ontology', path: 'ontologies', label: 'Ontology', target: 'ontology', grantKey: 'ontologyId', high: 'edit', deleting: 'ONTOLOGY_DELETING' },
];

describeAccessPg('Share API on PostgreSQL (#1377)', () => {
  let real: RealApp;
  let api: ApiClient;
  let prisma: PrismaService;
  const id = {} as Record<Who, string>;
  const token = {} as Record<Who, string>;

  async function person(who: Who, role: string, displayName: string, isActive = true) {
    const found = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const email = `${who}@example.com`;
    const user = await prisma.user.create({ data: { email, displayName, isActive, userRoles: { create: { roleId: found.id } } } });
    id[who] = user.id;
    token[who] = real.module.get(JwtService).sign({ sub: user.id, email, roles: [role] });
  }

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    real = await bootRealApp();
    api = new ApiClient(real.app);
    prisma = real.module.get(PrismaService);
    await person('admin', 'admin', 'Ada Admin');
    await person('owner', 'contributor', 'Olga Owner');
    // No name: the email stands in for a subject, and the owner has a null name
    await person('ana', 'contributor', '');
    await person('bob', 'contributor', 'Bob');
    await person('carl', 'contributor', 'Carl');
    await person('viewer', 'viewer', 'Vera');
    await person('off', 'contributor', 'Otto', false);
  }, 180_000);

  afterAll(async () => {
    await real?.close();
    await dropDatabase(DB);
  });

  const call = (who: Who | null, method: Method, path: string, body?: unknown, credential?: string) =>
    api.send(method, `/api${path}`, { token: credential ?? (who ? token[who] : undefined), body });

  describe.each(KINDS)('$type', (kind) => {
    const base = (item: string) => `/${kind.path}/${item}`;
    const access = (item: string) => `${base(item)}/access`;

    async function make(owner: Who | null = 'owner'): Promise<string> {
      const data = { id: randomUUID(), name: randomUUID(), ownerUserId: owner ? id[owner] : null };
      if (kind.type === 'connection') await prisma.dataConnection.create({ data: { ...data, dbType: 'postgresql', host: 'h', port: 5432 } });
      else if (kind.type === 'semantic_model') await prisma.semanticModel.create({ data: { ...data, status: 'ready' } });
      else await prisma.ontology.create({ data: { ...data, status: 'ready' } });
      return data.id;
    }
    const table = (): any => ({ connection: prisma.dataConnection, semantic_model: prisma.semanticModel, ontology: prisma.ontology })[kind.type];
    const share = (who: Who, item: string, subject: object, level = 'use') => call(who, 'put', access(item), { subject, level });
    const toUser = (who: Who) => ({ kind: 'user', id: id[who] });
    const everyone = { kind: 'everyone' };
    const group = async (...members: Who[]) =>
      (await prisma.userGroup.create({ data: { name: randomUUID(), members: { create: members.map((m) => ({ userId: id[m] })) } } })).id;
    const grants = async (item: string) => prisma.accessGrant.findMany({ where: { [kind.grantKey]: item }, orderBy: { createdAt: 'asc' } });
    const audits = async (item: string) =>
      (await prisma.auditEvent.findMany({ where: { targetType: kind.target, targetId: item, action: { startsWith: 'access.' } }, orderBy: { createdAt: 'asc' } })).map(
        ({ action, actorUserId, meta }) => ({ action, actorUserId, meta: meta as Record<string, any> }),
      );
    const ownerOf = async (item: string): Promise<string | null> => (await table().findUnique({ where: { id: item } })).ownerUserId;

    /** The four routes of one item. */
    const routes = (item: string, grantId: string = randomUUID()): [Method, string, unknown?][] => [
      ['get', access(item)],
      ['put', access(item), { subject: everyone, level: 'use' }],
      ['delete', `${access(item)}/${grantId}`],
      ['put', `${access(item)}/owner`, { userId: id.bob }],
    ];

    it('refuses an item without access with the body of an unknown id, the one the area uses', async () => {
      const item = await make();
      const [{ id: grantId }] = ((await share('owner', item, toUser('bob')).then(() => grants(item))) as { id: string }[]);
      const unknown = randomUUID();
      const comparable = (res: any, of: string) => ({ status: res.status, body: JSON.parse(JSON.stringify({ ...res.body, timestamp: '-' }).split(of).join('<id>')) });

      for (const [index, [method, path, body]] of routes(item, grantId).entries()) {
        const refused = await call('ana', method, path, body);
        const [, otherPath] = routes(unknown, grantId)[index];
        const missing = await call('ana', method, otherPath, body);
        expect(refused.status).toBe(404);
        expect(comparable(refused, item)).toEqual(comparable(missing, unknown));
        // An administrator learns the same about an unknown id
        expect(comparable(await call('admin', method, otherPath, body), unknown)).toEqual(comparable(missing, unknown));
      }
      const detail = await call('admin', 'get', base(unknown));
      const sharing = await call('ana', 'get', access(item));
      expect([detail.status, detail.body.code, detail.body.message]).toEqual([404, sharing.body.code, sharing.body.message.replace(item, unknown)]);
      expect(sharing.body.message).toBe(`${kind.label} with ID ${item} not found`);
      expect(await grants(item)).toHaveLength(1);
      expect(await ownerOf(item)).toBe(id.owner);
    });

    it('answers 400 for a malformed id, also of a grant', async () => {
      const item = await make();
      for (const [method, path, body] of [...routes('nope'), ['delete', `${access(item)}/nope`] as [Method, string, unknown?]]) {
        const res = await call('owner', method, path, body);
        expect([method, path, res.status]).toEqual([method, path, 400]);
      }
    });

    it('needs the write permission to change, before the item is looked at: a Viewer gets 403', async () => {
      const item = await make();
      await share('owner', item, toUser('viewer'), kind.high);
      for (const target of [item, randomUUID()]) {
        for (const [method, path, body] of routes(target).slice(1)) {
          const res = await call('viewer', method, path, body);
          expect([method, res.status, res.body.code]).toEqual([method, 403, 'FORBIDDEN']);
        }
      }
      expect((await call('viewer', 'get', access(item))).body.data).toEqual({ owner: { id: id.owner, displayName: 'Olga Owner' }, myLevel: kind.high, canShare: false });
      expect(await grants(item)).toHaveLength(1);
    });

    it('refuses a personal access token on every write, and lets it read', async () => {
      const made = await api.send('post', '/api/pat', { token: token.owner, body: { name: kind.type, durationValue: 1, durationUnit: 'days' } });
      const pat: string = made.body.data.token;
      expect(pat).toMatch(/^pat_/);
      const item = await make();
      expect((await call(null, 'get', access(item), undefined, pat)).status).toBe(200);
      for (const target of [item, randomUUID()]) {
        for (const [method, path, body] of routes(target).slice(1)) {
          const res = await call(null, method, path, body, pat);
          expect([method, res.status, res.body.code]).toEqual([method, 403, 'WEB_SESSION_REQUIRED']);
        }
      }
      expect(await grants(item)).toHaveLength(0);
    });

    it('shows the whole sharing to the owner and administrators, else the owner and your level', async () => {
      const item = await make();
      const groupId = await group('carl', 'ana');
      await share('owner', item, toUser('bob'), kind.high);
      await share('owner', item, { kind: 'group', id: groupId });
      const made = await share('admin', item, everyone);
      const [first, second, third] = await grants(item);
      const owner = { id: id.owner, displayName: 'Olga Owner' };
      const grantedBy = owner;
      const full = {
        owner,
        myLevel: 'owner',
        canShare: true,
        everyone: 'use',
        everyoneGrantId: third.id,
        grants: [
          { id: first.id, subject: { kind: 'user', id: id.bob, name: 'Bob', detail: 'bob@example.com' }, level: kind.high, grantedBy, createdAt: first.createdAt.toISOString() },
          { id: second.id, subject: { kind: 'group', id: groupId, name: expect.any(String), detail: 2 }, level: 'use', grantedBy, createdAt: second.createdAt.toISOString() },
        ],
      };
      expect([made.status, made.body.data]).toEqual([200, full]);
      for (const who of ['owner', 'admin'] as Who[]) expect((await call(who, 'get', access(item))).body.data).toEqual(full);
      for (const [who, myLevel] of [['bob', kind.high], ['ana', 'use'], ['carl', 'use']] as [Who, string][]) {
        expect([who, (await call(who, 'get', access(item))).body.data]).toEqual([who, { owner, myLevel, canShare: false }]);
      }
      // A person without a name is named by their email
      await share('owner', item, toUser('ana'));
      const named = (await call('owner', 'get', access(item))).body.data.grants.map((g: any) => g.subject.name);
      expect(named).toContain('ana@example.com');

      const ownerless = await make(null);
      expect((await call('admin', 'get', access(ownerless))).body.data).toMatchObject({ owner: null, myLevel: 'owner', grants: [], everyone: null, everyoneGrantId: null });
      expect((await call('owner', 'get', access(ownerless))).status).toBe(404);
    });

    it('lets nobody below owner change the access: 403 ACCESS_LEVEL_REQUIRED', async () => {
      const item = await make();
      for (const level of [...new Set(['use', kind.high])]) {
        await share('owner', item, toUser('bob'), level);
        const [{ id: grantId }] = await grants(item);
        for (const [method, path, body] of routes(item, grantId).slice(1)) {
          const res = await call('bob', method, path, body);
          expect([method, res.status, res.body.code, res.body.details]).toEqual([method, 403, 'ACCESS_LEVEL_REQUIRED', { required: 'owner', level }]);
        }
      }
      expect(await grants(item)).toHaveLength(1);
      expect(await ownerOf(item)).toBe(id.owner);
    });

    it('adds, changes and removes a grant, writes nothing for the same level, and audits ids and levels', async () => {
      const item = await make();
      const groupId = await group('carl');
      expect((await share('owner', item, { kind: 'group', id: groupId })).status).toBe(200);
      const [created] = await grants(item);
      expect(created).toMatchObject({ subject: 'group', groupId, userId: null, level: 'use', createdByUserId: id.owner });

      expect((await share('admin', item, { kind: 'group', id: groupId })).status).toBe(200);
      expect(await grants(item)).toEqual([created]);
      expect(await audits(item)).toHaveLength(1);

      if (kind.high === 'edit') {
        expect((await share('admin', item, { kind: 'group', id: groupId }, 'edit')).status).toBe(200);
        expect(await grants(item)).toEqual([expect.objectContaining({ id: created.id, level: 'edit', createdByUserId: id.owner })]);
      }
      const removed = await call('owner', 'delete', `${access(item)}/${created.id}`);
      expect([removed.status, removed.text]).toEqual([204, '']);
      expect((await call('carl', 'get', access(item))).status).toBe(404);
      const again = await call('owner', 'delete', `${access(item)}/${created.id}`);
      expect([again.status, again.body.code]).toEqual([404, 'GRANT_NOT_FOUND']);

      const meta = (from: string | null, to: string | null) => ({ subjectKind: 'group', subjectId: groupId, from, to });
      expect(await audits(item)).toEqual([
        { action: 'access.granted', actorUserId: id.owner, meta: meta(null, 'use') },
        ...(kind.high === 'edit' ? [{ action: 'access.changed', actorUserId: id.admin, meta: meta('use', 'edit') }] : []),
        { action: 'access.revoked', actorUserId: id.owner, meta: meta(kind.high, null) },
      ]);

      await share('owner', item, everyone);
      expect((await audits(item)).at(-1)!.meta).toEqual({ subjectKind: 'everyone', subjectId: null, from: null, to: 'use' });
      expect(JSON.stringify(await audits(item))).not.toContain('@');
    });

    it('refuses what cannot be shared, and stores nothing', async () => {
      const item = await make();
      const cases: [string, object, string, number, string][] = [
        ['the owner', toUser('owner'), 'use', 422, 'SUBJECT_IS_OWNER'],
        ['an unknown person', { kind: 'user', id: randomUUID() }, 'use', 422, 'SUBJECT_NOT_FOUND'],
        ['a disabled person', toUser('off'), 'use', 422, 'SUBJECT_NOT_FOUND'],
        ['an unknown group', { kind: 'group', id: randomUUID() }, 'use', 422, 'SUBJECT_NOT_FOUND'],
        ['the level owner', everyone, 'owner', 400, 'BAD_REQUEST'],
        ['everyone with an id', { kind: 'everyone', id: id.bob }, 'use', 400, 'BAD_REQUEST'],
        ['a person without an id', { kind: 'user' }, 'use', 400, 'BAD_REQUEST'],
        ...(kind.type === 'connection' ? ([['edit on a connection', everyone, 'edit', 422, 'LEVEL_NOT_ALLOWED']] as [string, object, string, number, string][]) : []),
      ];
      const got: unknown[] = [];
      for (const [name, subject, level] of cases) {
        const res = await share('owner', item, subject, level);
        got.push([name, res.status, res.body.code]);
      }
      expect(got).toEqual(cases.map(([name, , , status, code]) => [name, status, code]));
      expect(await grants(item)).toEqual([]);
      expect(await audits(item)).toEqual([]);
    });

    it('does not remove the grant of another item', async () => {
      const [item, other] = [await make(), await make()];
      await share('owner', other, everyone);
      const [{ id: grantId }] = await grants(other);
      for (const target of [grantId, randomUUID()]) {
        const res = await call('owner', 'delete', `${access(item)}/${target}`);
        expect([res.status, res.body.code]).toEqual([404, 'GRANT_NOT_FOUND']);
      }
      expect(await grants(other)).toHaveLength(1);
      expect(await audits(item)).toEqual([]);
    });

    if (kind.deleting) {
      it(`refuses writes with 409 ${kind.deleting} while it is being deleted`, async () => {
        const item = await make();
        await share('owner', item, toUser('bob'));
        const [{ id: grantId }] = await grants(item);
        await table().update({ where: { id: item }, data: { status: 'deleting' } });
        for (const [method, path, body] of routes(item, grantId).slice(1)) {
          const res = await call('admin', method, path, body);
          expect([method, res.status, res.body.code]).toEqual([method, 409, kind.deleting]);
        }
        expect((await call('owner', 'get', access(item))).status).toBe(200);
        expect(await grants(item)).toHaveLength(1);
        expect(await ownerOf(item)).toBe(id.owner);
        expect(await audits(item)).toHaveLength(1);
      });
    }

    it('writes one row and one consistent audit trail for requests at once', async () => {
      const item = await make();
      const levels = Array.from({ length: 12 }, (_, i) => (i % 2 ? kind.high : 'use'));
      const responses = await Promise.all(levels.map((level) => share('owner', item, toUser('bob'), level)));
      expect(responses.map((r) => r.status)).toEqual(Array(12).fill(200));
      const rows = await grants(item);
      expect(rows).toHaveLength(1);
      const trail = await audits(item);
      expect(trail.filter((a) => a.action === 'access.granted')).toHaveLength(1);
      // Each change starts where the one before ended (the order of the times may differ from that of the commits)
      const count = (values: (string | null)[]) => values.filter((v) => v !== null).sort();
      expect(count([...trail.map((a) => a.meta.from), rows[0].level])).toEqual(count(trail.map((a) => a.meta.to)));
    });

    it('gives the owner away only by an administrator, to a person who may hold it', async () => {
      const item = await make();
      const put = (who: Who, userId: string) => call(who, 'put', `${access(item)}/owner`, { userId });
      await share('owner', item, toUser('bob'), kind.high);
      await share('owner', item, toUser('carl'));

      const byOwner = await put('owner', id.bob);
      expect([byOwner.status, byOwner.body.code]).toEqual([403, 'FORBIDDEN']);
      for (const userId of [id.viewer, id.off, randomUUID()]) {
        const res = await put('admin', userId);
        expect([res.status, res.body.code]).toEqual([422, 'OWNER_NOT_ALLOWED']);
      }
      expect(await ownerOf(item)).toBe(id.owner);
      expect(await grants(item)).toHaveLength(2);

      const moved = await put('admin', id.bob);
      expect([moved.status, moved.body.data.owner, moved.body.data.grants.map((g: any) => g.subject.id)]).toEqual([200, { id: id.bob, displayName: 'Bob' }, [id.carl]]);
      expect((await call('owner', 'get', access(item))).status).toBe(404);
      expect((await call('bob', 'get', access(item))).body.data.myLevel).toBe('owner');

      // The same owner again changes and records nothing
      expect((await put('admin', id.bob)).status).toBe(200);
      expect((await audits(item)).filter((a) => a.action === 'access.owner_changed')).toEqual([
        { action: 'access.owner_changed', actorUserId: id.admin, meta: { fromUserId: id.owner, toUserId: id.bob, removedLevel: kind.high } },
      ]);
    });

    it('knows the owner also when their id is written in capitals', async () => {
      const item = await make();
      const shared = await share('owner', item, { kind: 'user', id: id.owner.toUpperCase() });
      const given = await call('admin', 'put', `${access(item)}/owner`, { userId: id.owner.toUpperCase() });
      expect({
        share: [shared.status, shared.body.code],
        grants: (await grants(item)).length,
        sameOwner: given.status,
        audited: (await audits(item)).map((a) => a.action),
      }).toEqual({ share: [422, 'SUBJECT_IS_OWNER'], grants: 0, sameOwner: 200, audited: [] });
    });

    it('never leaves the new owner a grant when shares race the change of owner', async () => {
      for (let round = 0; round < 8; round++) {
        const item = await make();
        const [first, moved, second] = await Promise.all([
          share('owner', item, toUser('bob')),
          call('admin', 'put', `${access(item)}/owner`, { userId: id.bob }),
          share('owner', item, everyone),
        ]);
        expect(moved.status).toBe(200);
        expect(await ownerOf(item)).toBe(id.bob);
        const rows = await grants(item);
        expect(rows.filter((r) => r.userId === id.bob)).toEqual([]);
        // Once the item is gone the old owner is refused (403 when everyone got `use` first); what they shared before stays
        expect([200, 403, 404]).toContain(first.status);
        expect([200, 404]).toContain(second.status);
        expect(rows.filter((r) => r.subject === 'everyone')).toHaveLength(second.status === 200 ? 1 : 0);
      }
    });

    it('answers `access` in the list and the detail: shared only to the owner', async () => {
      const item = await make();
      const owner = { id: id.owner, displayName: 'Olga Owner' };
      const read = async (who: Who) => {
        const detail = await call(who, 'get', base(item));
        const list = await call(who, 'get', `/${kind.path}?pageSize=100`);
        expect([detail.status, list.status]).toEqual([200, 200]);
        // The detail of a semantic model also says what its connections add (ACC.5)
        const { canReadWarehouse, missingSources, ...access } = detail.body.data.access;
        expect(list.body.data.items.find((i: any) => i.id === item).access).toEqual(access);
        if (kind.path === 'semantic-models') expect([canReadWarehouse, missingSources]).toEqual([true, access.level === 'use' ? undefined : []]);
        return access;
      };
      expect(await read('owner')).toEqual({ level: 'owner', owner, shared: 'private' });
      await share('owner', item, toUser('bob'), kind.high);
      expect(await read('owner')).toEqual({ level: 'owner', owner, shared: 'some' });
      expect(await read('bob')).toEqual({ level: kind.high, owner });
      await share('owner', item, everyone);
      expect(await read('admin')).toEqual({ level: 'owner', owner, shared: 'everyone' });
      expect(await read('viewer')).toEqual({ level: 'use', owner });
    });
  });
});
