/**
 * ACC.10 (#1384): the access review and its export on a real PostgreSQL, LLM
 * models included (MDL.6, #1392).
 * Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import * as XLSX from 'xlsx';
import { ACCESS_ITEMS, ACCESS_ITEM_TYPES, type AccessItemType } from '../src/access/access-items';
import { AccessService } from '../src/access/access.service';
import { ownedItemCounts } from '../src/access/owned-item-counts';
import { AccessReviewExportService } from '../src/access/review/access-review-export.service';
import { AccessReviewService, type ReviewItem } from '../src/access/review/access-review.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase } from './helpers/access-pg.helper';
import { RealApp, bootRealApp, seedDatabase, useEnvironment } from './helpers/auth-pg.helper';

const DB = 'knecta_access_review';
const ORDER: AccessItemType[] = ['ontology', 'semantic_model', 'connection', 'ai_model'];

/** A repeatable sequence, so that a failure can be run again. */
const seeded = (seed: number) => () => ((seed = (seed * 48271) % 2147483647) / 2147483647);

interface Person {
  id: string;
  email: string;
  token: string;
  role: string;
  isActive: boolean;
}

/** The rows of a CSV file without a quoted cell, by column name. */
const rowsOf = (text: string): Record<string, string>[] => {
  const [head, ...lines] = text.replace('\uFEFF', '').trimEnd().split('\r\n').map((line) => line.split(','));
  return lines.map((cells) => Object.fromEntries(head.map((name, index) => [name, cells[index]])));
};

describeAccessPg('Access review on PostgreSQL (#1384)', () => {
  let real: RealApp;
  let prisma: PrismaService;
  let access: AccessService;
  let admin: Person;
  let contributor: Person;

  async function person(role: string, displayName: string | null = null, isActive = true): Promise<Person> {
    const email = `${randomUUID()}@example.com`;
    const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const { id } = await prisma.user.create({ data: { email, displayName, isActive, userRoles: { create: { roleId } } } });
    return { id, email, role, isActive, token: real.module.get(JwtService).sign({ sub: id, email, roles: [role] }) };
  }
  const table = (type: AccessItemType): any => ({ connection: prisma.dataConnection, semantic_model: prisma.semanticModel, ontology: prisma.ontology, ai_model: prisma.llmModel })[type];
  let provider: string;
  const itemData = (type: AccessItemType, name: string, ownerUserId: string | null) => ({
    id: randomUUID(),
    name,
    ...(type !== 'ai_model' && { ownerUserId }),
    ...{ connection: { dbType: 'postgresql', host: 'h', port: 1 }, semantic_model: { status: 'ready' }, ontology: { status: 'ready' }, ai_model: { model: randomUUID(), providerId: provider } }[type],
  });
  const newProvider = async (name: string, enabled: boolean): Promise<string> =>
    (await prisma.llmProvider.create({ data: { type: 'openai', encryptedConfig: 'x', name, enabled } })).id;
  const item = async (type: AccessItemType, name: string, owner: Person | null = null): Promise<string> =>
    (await table(type).create({ data: itemData(type, name, owner?.id ?? null) })).id;
  const group = async (name: string, ...members: Person[]): Promise<string> =>
    (await prisma.userGroup.create({ data: { name, members: { create: members.map(({ id }) => ({ userId: id })) } } })).id;
  const grantData = (type: AccessItemType, id: string, to: { userId: string } | { groupId: string } | null, level: 'use' | 'edit' = 'use') => ({
    [ACCESS_ITEMS[type].grantKey]: id,
    level,
    subject: !to ? ('everyone' as const) : 'userId' in to ? ('user' as const) : ('group' as const),
    ...to,
  });
  /** Grants are listed by time, then id: each one made here is a second later than the one before, so none tie. */
  let grantedAt = Date.UTC(2026, 0, 1);
  const grant = async (...args: Parameters<typeof grantData>) => {
    await prisma.accessGrant.create({ data: { ...grantData(...args), createdAt: new Date((grantedAt += 1000)) } });
  };

  const get = (path: string, who: Person = admin) => request(real.app.getHttpServer()).get(`/api/access/review${path}`).set('Authorization', `Bearer ${who.token}`);
  const review = async (query = ''): Promise<{ items: ReviewItem[]; total: number; totalPages: number }> => {
    const res = await get(`?pageSize=100${query}`);
    expect([query, res.status]).toEqual([query, 200]);
    return res.body.data;
  };
  /** Every page of a review. */
  const all = async (query = ''): Promise<ReviewItem[]> => {
    const items: ReviewItem[] = [];
    for (let page = 1; ; page++) {
      const answer = await review(`&page=${page}${query}`);
      items.push(...answer.items);
      if (page >= answer.totalPages) {
        expect(items).toHaveLength(answer.total);
        return items;
      }
    }
  };
  const download = async (query = '', who?: Person) => {
    await real.module.get(AccessReviewExportService).exportLimiter.reset();
    return get(`/export?${query}`, who).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
  };

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    real = await bootRealApp();
    prisma = real.module.get(PrismaService);
    access = real.module.get(AccessService);
    admin = await person('admin', 'Rosa Medina');
    contributor = await person('contributor', 'Pablo Ortega');
  }, 180_000);

  afterAll(async () => {
    await real?.close();
    await dropDatabase(DB);
  });

  const clear = async () => {
    await prisma.ontology.deleteMany();
    await prisma.semanticModel.deleteMany();
    await prisma.dataConnection.deleteMany();
    await prisma.llmProvider.deleteMany();
    await prisma.userGroup.deleteMany();
    provider = await newProvider('On', true);
  };

  it('refuses a Contributor and a Viewer on both routes', async () => {
    for (const who of [contributor, await person('viewer')]) {
      expect((await get('', who)).status).toBe(403);
      expect((await get('/export', who)).status).toBe(403);
    }
    expect((await request(real.app.getHttpServer()).get('/api/access/review')).status).toBe(401);
  });

  describe('a few items', () => {
    let ana: Person;
    let luis: Person;
    let nameless: Person;
    let disabled: Person;
    let finance: string;
    let sales: string;
    const ids = {} as Record<'shared' | 'orphan' | 'open' | 'adminOwned', string>;

    beforeAll(async () => {
      await clear();
      ana = await person('contributor', 'Ana Torres');
      luis = await person('viewer', 'Luis Vega');
      nameless = await person('contributor');
      disabled = await person('contributor', 'Carmen Ruiz', false);
      finance = await group('Finance', luis, disabled, admin);
      sales = await group('Sales', luis, ana);
      ids.shared = await item('ontology', 'orders', ana);
      ids.orphan = await item('ontology', '=1+1', null);
      ids.open = await item('connection', 'Warehouse', nameless);
      ids.adminOwned = await item('semantic_model', 'Budget', admin);
      // One after the other: the order of the grants is that of their time
      await grant('ontology', ids.shared, { groupId: finance }, 'use');
      await grant('ontology', ids.shared, { groupId: sales }, 'edit');
      await grant('ontology', ids.shared, { userId: luis.id }, 'use');
      await grant('ontology', ids.shared, { userId: disabled.id }, 'edit');
      await grant('ontology', ids.shared, { userId: admin.id }, 'edit');
      await grant('ontology', ids.shared, { userId: nameless.id }, 'use');
      await grant('connection', ids.open, null);
      await grant('connection', ids.open, { userId: ana.id });
    });

    it('one row per item: owner, everyone, the first grants and the people, administrators and disabled people left out', async () => {
      const { items, total } = await review();
      expect(total).toBe(4);
      expect(items.map(({ id }) => id)).toEqual([ids.orphan, ids.shared, ids.adminOwned, ids.open]);
      const [orphan, shared, adminOwned, open] = items;
      expect(orphan).toEqual({ type: 'ontology', id: ids.orphan, name: '=1+1', owner: null, everyone: null, grants: [], grantCount: 0, peopleCount: 0 });
      expect(shared).toMatchObject({ owner: { id: ana.id, displayName: 'Ana Torres' }, everyone: null, grantCount: 6, peopleCount: 3 });
      expect(shared.grants).toHaveLength(5);
      expect(shared.grants.slice(0, 3)).toEqual([
        { id: expect.any(String), subject: { kind: 'group', id: finance, name: 'Finance', detail: 3 }, level: 'use' },
        { id: expect.any(String), subject: { kind: 'group', id: sales, name: 'Sales', detail: 2 }, level: 'edit' },
        { id: expect.any(String), subject: { kind: 'user', id: luis.id, name: 'Luis Vega', detail: luis.email }, level: 'use' },
      ]);
      expect(adminOwned).toMatchObject({ owner: { displayName: 'Rosa Medina' }, peopleCount: 0 });
      const everybody = await prisma.user.count({ where: { isActive: true, userRoles: { none: { role: { name: 'admin' } } } } });
      expect(open).toMatchObject({ owner: { displayName: nameless.email }, everyone: 'use', grantCount: 1, peopleCount: everybody });
    });

    it('filters by name, type, owner, no owner, group, sharing and person', async () => {
      const found = async (query: string) => (await review(query)).items.map(({ id }) => id);
      expect(await found('&q=ORD')).toEqual([ids.shared]);
      expect(await found('&q=%25')).toEqual([]);
      expect(await found('&type=connection')).toEqual([ids.open]);
      expect(await found(`&ownerId=${ana.id}`)).toEqual([ids.shared]);
      expect(await found('&ownerId=none')).toEqual([ids.orphan]);
      expect(await found(`&subjectKind=group&subjectId=${finance}`)).toEqual([ids.shared]);
      expect(await found('&shared=private')).toEqual([ids.orphan, ids.adminOwned]);
      expect(await found('&shared=some')).toEqual([ids.shared]);
      expect(await found('&shared=everyone')).toEqual([ids.open]);
      expect(await found(`&subjectKind=user&subjectId=${luis.id}`)).toEqual([ids.shared, ids.open]);
      expect(await found(`&subjectKind=user&subjectId=${luis.id}&shared=everyone&q=ware`)).toEqual([ids.open]);
      expect(await found(`&subjectKind=user&subjectId=${disabled.id}`)).toEqual([]);
      expect(await found(`&subjectKind=user&subjectId=${randomUUID()}`)).toEqual([]);
      expect(await found(`&subjectKind=user&subjectId=${admin.id}`)).toHaveLength(4);
    });

    it('pages, and refuses a subject without its id and the reverse', async () => {
      const page = (await get('?page=2&pageSize=3')).body.data;
      expect(page).toMatchObject({ total: 4, page: 2, pageSize: 3, totalPages: 2, items: [{ id: ids.open }] });
      expect((await get('?page=9')).body.data).toMatchObject({ items: [], total: 4, page: 9 });
      for (const query of ['?subjectKind=user', `?subjectId=${ana.id}`, '?ownerId=me', '?type=table', '/export?format=pdf']) {
        expect([query, (await get(query)).status]).toEqual([query, 400]);
      }
    });

    it('a type nobody owns has no owner, and is not among the items that miss one', async () => {
      const owned = jest.replaceProperty(ACCESS_ITEMS.connection, 'ownerColumn', null);
      try {
        expect((await review('&type=connection')).items).toMatchObject([{ id: ids.open, owner: null, everyone: 'use' }]);
        expect((await review('&type=connection&ownerId=none')).total).toBe(0);
        expect((await review(`&type=connection&ownerId=${nameless.id}`)).total).toBe(0);
        expect((await review(`&type=connection&subjectKind=user&subjectId=${luis.id}`)).total).toBe(1);
        expect(await access.levelOf({ id: nameless.id, roles: ['contributor'] }, 'connection', ids.open)).toBe('use');
        expect(await ownedItemCounts(prisma, [nameless.id])).toEqual(new Map([[nameless.id, 0]]));
      } finally {
        owned.restore();
      }
    });

    it('the export has one row for each way, without disabled people and administrators', async () => {
      const res = await download('type=ontology');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="knecta-access-review-\d{4}-\d\d-\d\d\.csv"$/);
      expect([res.headers['x-access-count'], res.headers['x-access-total'], res.headers['x-access-truncated']]).toEqual(['6', '6', 'false']);
      const rows = rowsOf(res.body.toString('utf8'));
      expect(rows.map((row) => [row.person, row.access_through, row.group, row.level]).sort()).toEqual(
        [
          ['Ana Torres', 'group', 'Sales', 'edit'],
          ['Ana Torres', 'owner', '', 'owner'],
          ['Luis Vega', 'group', 'Finance', 'use'],
          ['Luis Vega', 'group', 'Sales', 'edit'],
          ['Luis Vega', 'person', '', 'use'],
          [nameless.email, 'person', '', 'use'],
        ].sort(),
      );
      expect(rows.find((row) => row.access_through === 'owner')).toMatchObject({ item_type: 'ontology', item_id: ids.shared, item: 'orders', owner: 'Ana Torres', email: ana.email });
    });

    it('with a person or a group the export holds their rows only; an administrator has one per item', async () => {
      const through = async (query: string) => rowsOf((await download(query)).body.toString('utf8')).map((row) => [row.item_id, row.person, row.access_through]);
      expect(await through(`subjectKind=user&subjectId=${ana.id}`)).toEqual([
        [ids.shared, 'Ana Torres', 'group'],
        [ids.shared, 'Ana Torres', 'owner'],
        [ids.open, 'Ana Torres', 'everyone'],
        [ids.open, 'Ana Torres', 'person'],
      ]);
      expect(await through(`subjectKind=group&subjectId=${finance}`)).toEqual([[ids.shared, 'Luis Vega', 'group']]);
      expect(await through(`subjectKind=user&subjectId=${disabled.id}`)).toEqual([]);
      const own = await through(`subjectKind=user&subjectId=${admin.id}`);
      expect(own.map(([, , way]) => way)).toEqual(Array(4).fill('administrator'));
    });

    it('text is never a formula, in either format', async () => {
      const name = '=HYPERLINK("http://x")';
      const id = await item('connection', name, ana);
      await prisma.userGroup.update({ where: { id: sales }, data: { name: '@Sales' } });
      await grant('connection', id, { groupId: sales });
      const text = (await download('type=connection&shared=some')).body.toString('utf8');
      expect(text).toContain(`,"'=HYPERLINK(""http://x"")",`);
      expect(text).toContain(",'@Sales,");

      const res = await download('type=connection&shared=some&format=xlsx');
      expect(res.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      const sheet = XLSX.read(res.body, { cellFormula: true }).Sheets.Access;
      const cells = Object.entries(sheet).filter(([key]) => !key.startsWith('!')).map(([, cell]) => cell as XLSX.CellObject);
      expect(cells.filter((cell) => cell.f !== undefined || cell.t !== 's')).toEqual([]);
      const rows = XLSX.utils.sheet_to_json<Record<string, string>>(sheet);
      expect(rows).toHaveLength(Number(res.headers['x-access-count']));
      expect(rows[0]).toMatchObject({ item: name, person: 'Ana Torres' });
      expect(rows.map((row) => row.group).filter(Boolean)).toEqual(['@Sales', '@Sales']);
      await prisma.dataConnection.delete({ where: { id } });
    });

    it('cuts the file at the limit and says so', async () => {
      const service = real.module.get(AccessReviewExportService);
      const limits = service.limits;
      const whole = rowsOf((await download()).body.toString('utf8'));
      try {
        service.limits = { batchRows: 2, maxRows: 100_000 };
        expect(rowsOf((await download()).body.toString('utf8'))).toEqual(whole);
        service.limits = { batchRows: 2, maxRows: 5 };
        const cut = await download();
        expect([cut.headers['x-access-count'], cut.headers['x-access-total'], cut.headers['x-access-truncated']]).toEqual(['5', String(whole.length), 'true']);
        expect(rowsOf(cut.body.toString('utf8'))).toEqual(whole.slice(0, 5));
      } finally {
        service.limits = limits;
      }
    });

    it('is audited with the format and counts only', async () => {
      await prisma.auditEvent.deleteMany({ where: { action: 'access.review_exported' } });
      await download(`q=orders&subjectKind=user&subjectId=${luis.id}`);
      const events = await prisma.auditEvent.findMany({ where: { action: 'access.review_exported' } });
      expect(events).toMatchObject([{ actorUserId: admin.id, targetType: 'access_review', targetId: 'access_review' }]);
      expect(events[0].meta).toEqual({ format: 'csv', count: 3, total: 3, truncated: false });
    });

    it('10 exports a minute per person, counted together over two instances of the service', async () => {
      const other = await person('admin');
      const instances = [real.module.get(AccessReviewExportService), new AccessReviewExportService(prisma, real.module.get(AccessReviewService))];
      const answers = await Promise.allSettled(Array.from({ length: 12 }, (_, n) => instances[n % 2].checkRateLimit(other.id)));
      expect(answers.filter(({ status }) => status === 'fulfilled')).toHaveLength(10);
      for (const instance of instances) await expect(instance.checkRateLimit(other.id)).rejects.toMatchObject({ status: 429 });

      const res = await get('/export', other);
      expect([res.status, res.body.code]).toEqual([429, 'TOO_MANY_REQUESTS']);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(res.body.details).toEqual({ retryAfterSeconds: Number(res.headers['retry-after']) });
      // A refused request is not an export, and the count of one person is not that of another
      expect(await prisma.auditEvent.count({ where: { action: 'access.review_exported', actorUserId: other.id } })).toBe(0);
      await expect(instances[1].checkRateLimit((await person('admin')).id)).resolves.toBeUndefined();
    });

    it('the users list counts what a person owns, a group what is shared with it', async () => {
      const send = (path: string) => request(real.app.getHttpServer()).get(path).set('Authorization', `Bearer ${admin.token}`);
      const users = (await send('/api/users?pageSize=100')).body.data.items;
      const owned = (who: Person) => users.find((user: any) => user.id === who.id).ownedItemCount;
      expect([owned(ana), owned(nameless), owned(admin), owned(luis)]).toEqual([1, 1, 1, 0]);
      expect((await send(`/api/groups/${finance}`)).body.data.grantCount).toBe(1);
    });
  });

  describe('models of LLM providers (#1392)', () => {
    let ana: Person;
    let luis: Person;
    let finance: string;
    let everybody: number;
    const ids = {} as Record<'open' | 'forGroup' | 'forPerson' | 'secret' | 'ofOff' | 'connection' | 'orphan', string>;
    const found = async (query: string) => (await review(query)).items.map(({ id }) => id);
    const file = async (query: string) => {
      const res = await download(query);
      const rows = rowsOf(res.body.toString('utf8')).filter((row) => row.item_id);
      expect([res.headers['x-access-count'], res.headers['x-access-total']]).toEqual([String(rows.length), String(rows.length)]);
      return rows;
    };

    beforeAll(async () => {
      await clear();
      ana = await person('contributor', 'Ana Torres');
      luis = await person('viewer', 'Luis Vega');
      finance = await group('Finance', luis, admin);
      ids.open = await item('ai_model', 'Everyday');
      await prisma.llmModel.update({ where: { id: ids.open }, data: { isDefault: true, enabled: true } });
      ids.forGroup = await item('ai_model', 'Group');
      ids.forPerson = await item('ai_model', 'Person');
      ids.secret = await item('ai_model', 'Secret');
      ids.ofOff = (await prisma.llmModel.create({ data: { ...(itemData('ai_model', 'Unused', null) as any), enabled: true, providerId: await newProvider('Off', false) } })).id;
      ids.connection = await item('connection', 'Warehouse', ana);
      ids.orphan = await item('ontology', 'Orders');
      await grant('ai_model', ids.forGroup, { groupId: finance });
      await grant('ai_model', ids.forPerson, { userId: ana.id });
      await grant('ai_model', ids.ofOff, { userId: ana.id });
      everybody = await prisma.user.count({ where: { isActive: true, userRoles: { none: { role: { name: 'admin' } } } } });
    });

    it('come last, without an owner, also the ones that are off', async () => {
      const { items } = await review();
      expect(items.map(({ id }) => id)).toEqual([ids.orphan, ids.connection, ids.open, ids.forGroup, ids.forPerson, ids.secret, ids.ofOff]);
      expect(items.slice(2)).toMatchObject([
        { owner: null, everyone: 'use', grants: [], grantCount: 0, peopleCount: everybody },
        { owner: null, everyone: null, grantCount: 1, peopleCount: 1, grants: [{ subject: { kind: 'group', name: 'Finance' }, level: 'use' }] },
        { owner: null, everyone: null, grantCount: 1, peopleCount: 1, grants: [{ subject: { kind: 'user', id: ana.id }, level: 'use' }] },
        { owner: null, everyone: null, grants: [], grantCount: 0, peopleCount: 0 },
        { owner: null, everyone: null, grantCount: 1, peopleCount: 1 },
      ]);
    });

    it('every filter treats the default one as open to everyone', async () => {
      expect(await found('&type=ai_model&shared=everyone')).toEqual([ids.open]);
      expect(await found('&type=ai_model&shared=some')).toEqual([ids.forGroup, ids.forPerson, ids.ofOff]);
      expect(await found('&type=ai_model&shared=private')).toEqual([ids.secret]);
      expect(await found(`&subjectKind=user&subjectId=${ana.id}&type=ai_model`)).toEqual([ids.open, ids.forPerson, ids.ofOff]);
      expect(await found(`&subjectKind=user&subjectId=${luis.id}`)).toEqual([ids.open, ids.forGroup]);
      expect(await found(`&subjectKind=user&subjectId=${admin.id}&type=ai_model`)).toHaveLength(5);
      expect(await found(`&subjectKind=group&subjectId=${finance}`)).toEqual([ids.forGroup]);
      // From the grants alone, as the page of the providers shows it
      expect((await access.sharedOf('ai_model', [ids.open])).get(ids.open)).toBe('private');
    });

    it('miss no owner, belong to nobody, and count for a group', async () => {
      expect(await found('&ownerId=none')).toEqual([ids.orphan]);
      expect(await found('&ownerId=none&type=ai_model')).toEqual([]);
      expect(await found(`&ownerId=${ana.id}`)).toEqual([ids.connection]);
      expect(await ownedItemCounts(prisma, [ana.id, luis.id])).toEqual(new Map([[ana.id, 1], [luis.id, 0]]));
      const { body } = await request(real.app.getHttpServer()).get(`/api/groups/${finance}`).set('Authorization', `Bearer ${admin.token}`);
      expect(body.data.grantCount).toBe(1);
    });

    it('the file has a row "everyone" of the default one for each person', async () => {
      const rows = await file('type=ai_model');
      const open = rows.filter((row) => row.item_id === ids.open);
      expect(open).toHaveLength(everybody);
      expect(new Set(open.map((row) => row.email)).size).toBe(everybody);
      expect(new Set(open.map((row) => [row.item_type, row.owner, row.access_through, row.group, row.level].join()))).toEqual(new Set(['ai_model,,everyone,,use']));
      expect(rows.slice(everybody).map((row) => [row.item, row.person, row.access_through, row.group])).toEqual([
        ['Group', 'Luis Vega', 'group', 'Finance'],
        ['Person', 'Ana Torres', 'person', ''],
        ['Unused', 'Ana Torres', 'person', ''],
      ]);
      expect((await file(`type=ai_model&subjectKind=user&subjectId=${luis.id}`)).map((row) => [row.item, row.access_through])).toEqual([['Everyday', 'everyone'], ['Group', 'group']]);
      expect((await file(`type=ai_model&subjectKind=group&subjectId=${finance}`)).map((row) => row.item)).toEqual(['Group']);
      expect(await file(`type=ai_model&subjectKind=user&subjectId=${admin.id}`)).toHaveLength(5);
    });

    it('a default one that is also shared with everyone and with a person is not counted twice', async () => {
      const before = await file('type=ai_model&shared=everyone');
      await grant('ai_model', ids.open, null);
      expect(await file('type=ai_model&shared=everyone')).toEqual(before);
      await grant('ai_model', ids.open, { userId: ana.id });
      expect((await review('&shared=everyone')).items).toMatchObject([{ id: ids.open, everyone: 'use', grantCount: 1, peopleCount: everybody }]);
      expect(await file('type=ai_model&shared=everyone')).toHaveLength(everybody + 1);
      // Another default: what is left are its grants
      await prisma.llmModel.update({ where: { id: ids.open }, data: { isDefault: false } });
      await prisma.accessGrant.deleteMany({ where: { llmModelId: ids.open, subject: 'everyone' } });
      expect((await review('&type=ai_model&shared=some&q=every')).items).toMatchObject([{ id: ids.open, everyone: null, peopleCount: 1 }]);
    });
  });

  describe('generated sets', () => {
    /** Items with owners, grants to people and groups and to everyone; returns the people. */
    async function generate(people: number, items: number, groups: number, groupSize: number) {
      await clear();
      const random = seeded(7);
      const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)];
      const roles = new Map((await prisma.role.findMany()).map(({ name, id }) => [name, id]));
      const made = Array.from({ length: people }, (_, n) => ({
        id: randomUUID(),
        email: `p${n}-${randomUUID()}@example.com`,
        displayName: `Persona ${n}`,
        isActive: n % 10 !== 0,
        role: n % 25 === 1 ? 'admin' : n % 3 === 0 ? 'viewer' : 'contributor',
      }));
      await prisma.user.createMany({ data: made.map(({ role: _role, ...user }) => user) });
      await prisma.userRole.createMany({ data: made.map(({ id, role }) => ({ userId: id, roleId: roles.get(role)! })) });
      const groupIds = Array.from({ length: groups }, () => randomUUID());
      await prisma.userGroup.createMany({ data: groupIds.map((id, n) => ({ id, name: `Grupo ${n}` })) });
      await prisma.userGroupMember.createMany({
        data: groupIds.flatMap((groupId) => Array.from({ length: groupSize }, () => ({ groupId, userId: pick(made).id }))),
        skipDuplicates: true,
      });
      const grants: ReturnType<typeof grantData>[] = [];
      for (const type of ACCESS_ITEM_TYPES) {
        const rows = Array.from({ length: Math.ceil(items / ACCESS_ITEM_TYPES.length) }, (_, n) => itemData(type, `Item ${n}`, random() < 0.1 ? null : pick(made).id));
        await table(type).createMany({ data: rows });
        if (type === 'ai_model') await prisma.llmModel.update({ where: { id: rows[0].id }, data: { isDefault: true, enabled: true } });
        for (const { id } of rows) {
          if (random() < 0.2) grants.push(grantData(type, id, null));
          const users = new Set(Array.from({ length: Math.floor(random() * 6) }, () => pick(made).id));
          users.forEach((userId) => grants.push(grantData(type, id, { userId })));
          const shared = new Set(Array.from({ length: Math.floor(random() * 4) }, () => pick(groupIds)));
          shared.forEach((groupId) => grants.push(grantData(type, id, { groupId }, ACCESS_ITEMS[type].grantLevels.at(-1)!)));
        }
      }
      await prisma.accessGrant.createMany({ data: grants });
      return made;
    }

    it('the review of a person equals `where` for every person, and the counts and the file agree with it', async () => {
      const people = await generate(40, 60, 6, 6);
      const reached = new Map<string, Set<string>>();
      for (const { id, role, isActive } of people) {
        const expected = (
          await Promise.all(ORDER.map(async (type) => (await table(type).findMany({ where: access.where({ id, roles: [role] }, type), select: { id: true } })).map((row: { id: string }) => row.id)))
        ).flat();
        const found = (await all(`&subjectKind=user&subjectId=${id}`)).map((row) => row.id);
        expect(found.sort()).toEqual(isActive ? expected.sort() : []);
        if (isActive && role !== 'admin') for (const itemId of found) reached.set(itemId, (reached.get(itemId) ?? new Set()).add(id));
      }
      expect(await prisma.llmModel.count({ where: { isDefault: true, grants: { none: { subject: 'everyone' } } } })).toBe(1);
      // People of the other tests, who reach what everyone does
      const outside = await prisma.user.count({ where: { isActive: true, id: { notIn: people.map(({ id }) => id) }, userRoles: { none: { role: { name: 'admin' } } } } });
      const items = await all();
      expect(items.map(({ type }) => ORDER.indexOf(type))).toEqual(items.map(({ type }) => ORDER.indexOf(type)).sort());
      for (const row of items) {
        expect([row.id, row.peopleCount]).toEqual([row.id, (reached.get(row.id)?.size ?? 0) + (row.everyone ? outside : 0)]);
      }
      const rows = rowsOf((await download()).body.toString('utf8'));
      const inFile = new Map<string, Set<string>>();
      for (const row of rows) inFile.set(row.item_id, (inFile.get(row.item_id) ?? new Set()).add(row.email));
      expect(items.map(({ id }) => inFile.get(id)?.size ?? 0)).toEqual(items.map(({ peopleCount }) => peopleCount));
      expect(new Set(rows.map((row) => `${row.item_id} ${row.email} ${row.access_through} ${row.group}`)).size).toBe(rows.length);
    }, 120_000);

    it('2,000 items and 1,000 people: a page takes less than 1 s, and the export is read in parts', async () => {
      const people = await generate(1_000, 2_000, 50, 40);
      const asked = people.find(({ isActive, role }) => isActive && role === 'contributor')!;
      const times: Record<string, number> = {};
      const timed = async (name: string, run: () => PromiseLike<{ status: number }>) => {
        const taken: number[] = [];
        for (let n = 0; n < 5; n++) {
          const start = performance.now();
          expect((await run()).status).toBe(200);
          taken.push(performance.now() - start);
        }
        times[name] = Math.round(Math.max(...taken));
      };
      await timed('first page', () => get('?pageSize=20'));
      await timed('last page', () => get('?pageSize=20&page=100'));
      await timed('100 rows', () => get('?pageSize=100'));
      await timed('one person', () => get(`?subjectKind=user&subjectId=${asked.id}`));
      await timed('shared, name', () => get('?shared=some&q=1'));

      let peak = 0;
      const before = process.memoryUsage().rss;
      const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss - before)), 20);
      const files: Record<string, unknown> = {};
      for (const format of ['csv', 'xlsx']) {
        const start = performance.now();
        const res = await download(`format=${format}`);
        files[format] = { ms: Math.round(performance.now() - start), bytes: res.body.length, extraRssMb: Math.round(peak / 1e6) };
        expect([res.headers['x-access-count'], res.headers['x-access-truncated']]).toEqual(['100000', 'true']);
        if (format === 'csv') expect(rowsOf(res.body.toString('utf8'))).toHaveLength(100_000);
      }
      clearInterval(watch);
      process.stdout.write(`access review, slowest of 5 (ms): ${JSON.stringify(times)}; export: ${JSON.stringify(files)}\n`);
      expect(Math.max(...Object.values(times))).toBeLessThan(1_000);
    }, 180_000);
  });
});
