/**
 * ACC.3 (#1377): `AccessService` on a real PostgreSQL. The levels, the two list
 * filters and the page queries must give one answer. Opt-in:
 * ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { systemActor, type AccessActor, type PersonActor } from '../src/access/access-actor';
import { ACCESS_ITEMS, type AccessItemType, type AccessLevel } from '../src/access/access-items';
import { AccessService } from '../src/access/access.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase } from './helpers/access-pg.helper';
import { pgSettings } from './helpers/auth-pg.helper';

const DB = 'knecta_access_service';
const TYPES: AccessItemType[] = ['connection', 'semantic_model', 'ontology'];
/** An LLM model has no owner; the default one is open to all (#1392). */
const ALL_TYPES: AccessItemType[] = [...TYPES, 'ai_model'];
const PROVIDER = randomUUID();

/** A repeatable sequence, so that a failure can be run again. */
const seeded = (seed: number) => () => ((seed = (seed * 48271) % 2147483647) / 2147483647);

describeAccessPg('AccessService on PostgreSQL (#1377)', () => {
  let prisma: PrismaClient<Prisma.PrismaClientOptions, 'query'>;
  let access: AccessService;
  let queries: string[] = [];

  const model = (type: AccessItemType): any => ({ connection: prisma.dataConnection, semantic_model: prisma.semanticModel, ontology: prisma.ontology, ai_model: prisma.llmModel })[type];
  const itemData = (type: AccessItemType, name: string, ownerUserId: string | null, isDefault = false) =>
    type === 'ai_model'
      ? { id: randomUUID(), name, model: randomUUID(), providerId: PROVIDER, enabled: true, isDefault }
      : type === 'connection'
      ? { id: randomUUID(), name, ownerUserId, dbType: 'postgresql' as const, host: 'h', port: 1 }
      : { id: randomUUID(), name, ownerUserId, status: 'ready' as const };
  const item = async (type: AccessItemType, ownerUserId: string | null = null): Promise<string> =>
    (await model(type).create({ data: itemData(type, 'x', ownerUserId) })).id;
  const person = async (roles = ['contributor']): Promise<PersonActor> => ({
    id: (await prisma.user.create({ data: { email: `${randomUUID()}@example.com` } })).id,
    roles,
  });
  const group = async (...members: PersonActor[]) =>
    (await prisma.userGroup.create({ data: { name: randomUUID(), members: { create: members.map((m) => ({ userId: m.id })) } } })).id;
  const grant = (type: AccessItemType, id: string, to: { userId: string } | { groupId: string } | null, level: 'use' | 'edit' = 'use') =>
    prisma.accessGrant.create({
      data: { [ACCESS_ITEMS[type].grantKey]: id, level, subject: !to ? 'everyone' : 'userId' in to ? 'user' : 'group', ...to },
    });

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    const { user, password, host, port } = pgSettings;
    prisma = new PrismaClient({
      datasources: { db: { url: `postgresql://${user}:${password}@${host}:${port}/${DB}` } },
      log: [{ emit: 'event', level: 'query' }],
    });
    prisma.$on('query', (event) => queries.push(event.query));
    access = new AccessService(prisma as unknown as PrismaService);
    await prisma.llmProvider.create({ data: { id: PROVIDER, type: 'openai', name: 'P', encryptedConfig: 'x' } });
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await dropDatabase(DB);
  });

  describe.each(TYPES)('levelOf: %s', (type) => {
    /** A connection is shared with `use` only. */
    const higher = type === 'connection' ? 'use' : 'edit';
    let me: PersonActor;
    let other: PersonActor;
    let admin: PersonActor;

    beforeAll(async () => {
      [me, other, admin] = [await person(), await person(), await person(['admin'])];
    });

    const cases: [string, AccessLevel | null, (id: string) => Promise<unknown>][] = [
      ['nothing shared', null, async () => undefined],
      ['shared with another person and their group', null, async (id) => {
        await grant(type, id, { userId: other.id }, higher);
        await grant(type, id, { groupId: await group(other) }, higher);
      }],
      ['everyone', 'use', (id) => grant(type, id, null)],
      ['the person', higher, (id) => grant(type, id, { userId: me.id }, higher)],
      ['one group', higher, async (id) => grant(type, id, { groupId: await group(me) }, higher)],
      ['two groups with different levels', higher, async (id) => {
        await grant(type, id, { groupId: await group(me) }, higher);
        await grant(type, id, { groupId: await group(me) }, 'use');
      }],
      ['everyone below the person', higher, async (id) => {
        await grant(type, id, null, 'use');
        await grant(type, id, { userId: me.id }, higher);
      }],
    ];

    it.each(cases)('%s gives %s', async (_name, expected, share) => {
      const id = await item(type, other.id);
      await share(id);
      expect(await access.levelOf(me, type, id)).toBe(expected);
    });

    it('owner: the owner and an administrator, with or without grants and on an item without an owner', async () => {
      const [mine, ownerless] = [await item(type, me.id), await item(type)];
      await grant(type, mine, null);
      expect([await access.levelOf(me, type, mine), await access.levelOf(admin, type, mine)]).toEqual(['owner', 'owner']);
      expect([await access.levelOf(me, type, ownerless), await access.levelOf(admin, type, ownerless)]).toEqual([null, 'owner']);
    });

    it('an unknown id gives null to everyone, administrators and the system too', async () => {
      for (const actor of [me, admin, systemActor()]) {
        expect(await access.levelOf(actor, type, randomUUID())).toBeNull();
      }
      await expect(access.assert(admin, type, randomUUID(), 'use')).rejects.toMatchObject({ status: 404 });
    });

    it('assert: 404 without access, 403 with the two levels below, else the level', async () => {
      const id = await item(type, other.id);
      await expect(access.assert(me, type, id, 'use')).rejects.toMatchObject({ status: 404, message: `${ACCESS_ITEMS[type].label} with ID ${id} not found` });
      await grant(type, id, { userId: me.id });
      await expect(access.assert(me, type, id, 'use')).resolves.toBe('use');
      await expect(access.assert(me, type, id, 'owner')).rejects.toMatchObject({
        status: 403,
        response: { code: 'ACCESS_LEVEL_REQUIRED', details: { required: 'owner', level: 'use' } },
      });
    });

    it('a removed grant, membership or ownership counts on the next call', async () => {
      const id = await item(type, other.id);
      const groupId = await group(me);
      const direct = await grant(type, id, { userId: me.id });
      await grant(type, id, { groupId }, higher);
      expect(await access.levelOf(me, type, id)).toBe(higher);
      await prisma.userGroupMember.deleteMany({ where: { groupId } });
      expect(await access.levelOf(me, type, id)).toBe('use');
      await prisma.accessGrant.delete({ where: { id: direct.id } });
      expect(await access.levelOf(me, type, id)).toBeNull();
      await model(type).update({ where: { id }, data: { ownerUserId: me.id } });
      expect(await access.levelOf(me, type, id)).toBe('owner');
      await model(type).update({ where: { id }, data: { ownerUserId: other.id } });
      expect(await access.levelOf(me, type, id)).toBeNull();
    });
  });

  describe('where, sqlWhere, levelsOf and describe on a generated set of 200 items and 6 people', () => {
    interface Item {
      id: string;
      name: string;
      owner: string | null;
      isDefault: boolean;
      everyone: 'use' | 'edit' | null;
      users: Map<string, 'use' | 'edit'>;
      groups: Map<string, 'use' | 'edit'>;
    }
    let people: PersonActor[];
    const memberships = new Map<string, string[]>();
    const sets = new Map<AccessItemType, Item[]>();

    beforeAll(async () => {
      const random = seeded(1377);
      const some = (share: number) => random() < share;
      people = [await person(['admin'])];
      for (let i = 1; i < 6; i++) people.push(await person());
      // The last person is in no group and gets no grant of their own
      const groups = [];
      for (let g = 0; g < 5; g++) {
        const members = people.slice(1, 5).filter(() => some(0.4));
        const id = await group(...members);
        groups.push(id);
        members.forEach((m) => memberships.set(m.id, [...(memberships.get(m.id) ?? []), id]));
      }
      for (const type of ALL_TYPES) {
        const isModel = type === 'ai_model';
        const level = () => (type === 'connection' || isModel || some(0.6) ? ('use' as const) : ('edit' as const));
        const items: Item[] = Array.from({ length: 200 }, (_, n) => ({
          id: randomUUID(),
          name: `item-${n}`,
          owner: isModel || some(0.3) ? null : people[Math.floor(random() * 5)].id,
          // Item 0 is the default model, whatever its grants
          isDefault: isModel && n === 0,
          everyone: some(0.08) ? level() : null,
          users: new Map(people.slice(0, 5).filter(() => some(0.08)).map((p) => [p.id, level()])),
          groups: new Map(groups.filter(() => some(0.08)).map((g) => [g, level()])),
        }));
        sets.set(type, items);
        await model(type).createMany({ data: items.map((i) => ({ ...itemData(type, i.name, i.owner, i.isDefault), id: i.id })) });
        await prisma.accessGrant.createMany({
          data: items.flatMap((i) => {
            const on = { [ACCESS_ITEMS[type].grantKey]: i.id };
            return [
              ...(i.everyone ? [{ ...on, subject: 'everyone' as const, level: i.everyone }] : []),
              ...[...i.users].map(([userId, l]) => ({ ...on, subject: 'user' as const, userId, level: l })),
              ...[...i.groups].map(([groupId, l]) => ({ ...on, subject: 'group' as const, groupId, level: l })),
            ];
          }),
        });
      }
    }, 120_000);

    /** The rule of the spec, written a second time. */
    const expected = (actor: AccessActor, i: Item): AccessLevel | null => {
      if (!('id' in actor) || actor.roles.includes('admin') || i.owner === actor.id) return 'owner';
      const found = [i.isDefault ? 'use' : null, i.everyone, i.users.get(actor.id), ...(memberships.get(actor.id) ?? []).map((g) => i.groups.get(g))];
      return found.includes('edit') ? 'edit' : found.includes('use') ? 'use' : null;
    };
    const sharedOf = (i: Item) => (i.everyone ? 'everyone' : i.users.size || i.groups.size ? 'some' : 'private');
    const sorted = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

    it.each(ALL_TYPES)('all agree for every person: %s', async (type) => {
      const items = sets.get(type)!;
      const ids = items.map((i) => i.id);
      const table = Prisma.raw(ACCESS_ITEMS[type].table);
      const seen = new Set<string | null>();
      for (const actor of [...people, systemActor()]) {
        const levels = new Map(items.flatMap((i) => (expected(actor, i) ? [[i.id, expected(actor, i)!] as const] : [])));
        items.forEach((i) => seen.add(expected(actor, i)));
        const reachable = [...levels.keys()].sort();
        const where = access.where(actor, type);
        const sqlWhere = access.sqlWhere(actor, type, 'o');

        expect(sorted(await model(type).findMany({ where: { AND: [{ id: { in: ids } }, where] }, select: { id: true } }))).toEqual(reachable);
        expect(sorted(await prisma.$queryRaw<{ id: string }[]>`SELECT o.id FROM ${table} o WHERE o.id = ANY(${ids}::uuid[]) AND ${sqlWhere}`)).toEqual(reachable);
        expect(new Map([...(await access.levelsOf(actor, type, ids))].sort())).toEqual(new Map([...levels].sort()));

        const described = await access.describe(actor, type, ids);
        expect([...described.keys()].sort()).toEqual(reachable);
        for (const i of items.filter((x) => levels.has(x.id))) {
          const level = levels.get(i.id)!;
          expect(described.get(i.id)).toEqual({
            level,
            owner: i.owner ? { id: i.owner, displayName: null } : null,
            ...(level === 'owner' && { shared: sharedOf(i) }),
          });
        }
        for (const i of items) expect([i.name, await access.levelOf(actor, type, i.id)]).toEqual([i.name, levels.get(i.id) ?? null]);

        // With the OR of a search, neither replaces the other
        const search = { OR: [{ name: { contains: '-1' } }, { name: { endsWith: '7' } }] };
        const wanted = items.filter((i) => levels.has(i.id) && (i.name.includes('-1') || i.name.endsWith('7'))).map((i) => i.id).sort();
        for (const combined of [{ AND: [search, where] }, { ...search, ...where }, { ...where, ...search }]) {
          expect(sorted(await model(type).findMany({ where: combined, select: { id: true } })).filter((id) => ids.includes(id))).toEqual(wanted);
        }
      }
      // The set is not one-sided
      expect(seen).toEqual(new Set(type === 'connection' || type === 'ai_model' ? [null, 'use', 'owner'] : [null, 'use', 'edit', 'owner']));
    }, 120_000);
  });

  describe('misuse', () => {
    it.each(['', undefined])('a person with the id %j gets an error, never everything', async (id) => {
      const nobody = { id, roles: ['contributor'] } as unknown as PersonActor;
      for (const type of ALL_TYPES) {
        expect(() => access.where(nobody, type)).toThrow('without an id');
        expect(() => access.sqlWhere(nobody, type, 'o')).toThrow('without an id');
        await expect(access.levelOf(nobody, type, randomUUID())).rejects.toThrow('without an id');
        await expect(access.levelsOf(nobody, type, [randomUUID()])).rejects.toThrow('without an id');
        await expect(access.describe(nobody, type, [randomUUID()])).rejects.toThrow('without an id');
      }
    });

    it.each(['ag', 'agm', '', 'O', '1o', 'o.x', 'o o', 'o; DROP TABLE users', "o'"])('refuses the alias %j, for an administrator too', (alias) => {
      for (const roles of [['contributor'], ['admin']]) {
        expect(() => access.sqlWhere({ id: randomUUID(), roles }, 'ontology', alias)).toThrow('alias');
      }
    });

    it('the system actor passes every check', async () => {
      const id = await item('ontology');
      await expect(access.assert(systemActor(), 'ontology', id, 'owner')).resolves.toBe('owner');
      expect(access.where(systemActor(), 'ontology')).toEqual({});
      expect(access.sqlWhere(systemActor(), 'ontology', 'o').sql).toBe('TRUE');
    });
  });

  it('lists 1,000 items for a person in 20 groups with one query more, and no query per item', async () => {
    const me = await person();
    const groups = [];
    for (let i = 0; i < 20; i++) groups.push(await group(me));
    const items = Array.from({ length: 1000 }, (_, n) => itemData('ontology', `listed-${n}`, n % 10 === 0 ? me.id : null));
    await prisma.ontology.createMany({ data: items as Prisma.OntologyCreateManyInput[] });
    await prisma.accessGrant.createMany({
      data: items.map((i, n) => ({ ontologyId: i.id, subject: 'group' as const, groupId: groups[n % 20], level: 'use' as const })),
    });
    await prisma.$executeRawUnsafe('ANALYZE');

    const list = (where: Prisma.OntologyWhereInput) =>
      prisma.ontology.findMany({ where: { AND: [{ name: { startsWith: 'listed-' } }, where] }, orderBy: { createdAt: 'desc' }, take: 1000 });
    const counted = async <T>(work: () => Promise<T>) => {
      queries = [];
      const started = performance.now();
      const result = await work();
      const ms = performance.now() - started;
      // The events arrive after the answer
      await new Promise((done) => setTimeout(done, 100));
      return { result, ms, count: queries.length };
    };

    const open = await counted(() => list({}));
    const filtered = await counted(() => list(access.where(me, 'ontology')));
    const full = await counted(async () => access.withAccessPage(me, 'ontology', { items: await list(access.where(me, 'ontology')) }));

    expect(open.count).toBeGreaterThan(0);
    expect(filtered.count).toBe(open.count);
    expect(full.count).toBe(open.count + 1);
    expect(full.result.items).toHaveLength(1000);
    expect(full.result.items.filter((i) => i.access.level === 'owner')).toHaveLength(100);
    expect(full.result.items.filter((i) => i.access.level === 'use')).toHaveLength(900);
    process.stdout.write(
      `1,000 items, 20 groups: without access ${open.ms.toFixed(0)} ms (${open.count} queries), with where ${filtered.ms.toFixed(0)} ms, ` +
        `with where and access ${full.ms.toFixed(0)} ms (${full.count} queries)\n`,
    );
  }, 60_000);
});
