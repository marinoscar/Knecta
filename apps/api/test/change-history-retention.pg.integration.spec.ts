/**
 * CH.10 (#1171): retention of change history on a real PostgreSQL. After a run
 * every version left must rebuild to what it recorded, whatever was deleted.
 *
 * It deletes across the whole tables, so it makes, migrates and drops its own
 * database. Opt-in, with the switches of helpers/auth-pg.helper.
 *
 *   AUTH_E2E_IT=1 npx jest --config ./test/jest.config.js change-history-retention.pg -w 1
 *
 * The database is not in UTC, so a day taken in its own zone would fail.
 */
import { Logger } from '@nestjs/common';
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { compareVersions, historyStart, readHistoryStats, readTimeline, readVersion } from '../src/change-history/change-reads';
import { insertVersion, latestVersion, lineagesFor, loadState, putBlobs, storeFullCopy } from '../src/change-history/change-store';
import type { ChangeAction, HistoryItem, HistoryState, HistorySubject } from '../src/change-history/change-types';
import { diffStates } from '../src/change-history/diff';
import { HistoryPinsService } from '../src/change-history/history-pins.service';
import { blobHash, documentFromState, modelEntriesOf, modelStateOf } from '../src/change-history/model-state';
import { stateHash } from '../src/change-history/rebuild';
import { ChangeHistoryRetentionService } from '../src/change-history/retention/change-history-retention.service';
import { lockSubject } from '../src/change-history/subject-lock';
import { copy, expr, field, itemByKey, rowsFor, salesDocument, type Stored } from '../src/change-history/__tests__/fixtures';
import { DEFAULT_SYSTEM_SETTINGS } from '../src/common/types/settings.types';
import { stableJson } from '../src/semantic-models/elements/element-document';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { createFreshDatabase, describeAuthPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/auth-pg.helper';

const DB = 'knecta_change_history_retention_1171';
const NOW = new Date('2026-12-26T05:40:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);
/** Midnight UTC that begins the first day kept with 365 days. */
const CUTOFF = new Date('2025-12-26T00:00:00.000Z');
const PAGE = { page: 1, pageSize: 50 };

/** Numbers from a fixed seed (mulberry32): a failure can be run again. */
const numbersFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

jest.setTimeout(300_000);

describeAuthPg('Change history retention on PostgreSQL (#1171)', () => {
  let db: PrismaClient;
  let service: ChangeHistoryRetentionService;
  let connectionId: string;
  let userId: string;
  let logged: string[];

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    const admin = await openClient(DB);
    await admin.query(`ALTER DATABASE "${DB}" SET timezone = 'Pacific/Kiritimati'`); // 14 hours ahead of UTC
    await admin.end();
    db = new PrismaClient({ datasourceUrl: `postgresql://${pgSettings.user}:${encodeURIComponent(pgSettings.password)}@${pgSettings.host}:${pgSettings.port}/${DB}` });
    userId = (await db.user.create({ data: { email: 'lucia.herrera@example.test', displayName: 'Lucía Herrera' } })).id;
    connectionId = (await db.dataConnection.create({ data: { name: 'Shop', dbType: 'postgresql', host: 'none', port: 1 } })).id;
  });

  afterAll(async () => {
    await db?.$disconnect();
    await dropDatabase(DB);
  });

  beforeEach(async () => {
    logged = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(`${level} ${args.map(String).join(' ')}`));
    }
    service = new ChangeHistoryRetentionService(db as any, new SystemSettingsService(db as any));
    await db.ontology.deleteMany();
    await db.semanticModel.deleteMany();
    await db.auditEvent.deleteMany();
    await db.systemSettings.deleteMany();
  });
  afterEach(() => jest.restoreAllMocks());

  const limits = (some: Partial<{ subjects: number; versions: number; batchVersions: number; batchItems: number }>) =>
    Object.assign((service as any).limits, some);
  const store = (retentionDays: unknown) =>
    db.systemSettings.create({ data: { key: 'global', value: { ...DEFAULT_SYSTEM_SETTINGS, changeHistory: { retentionDays } } as any } });

  // ------------------------------------------------------------- subjects

  interface Recorded {
    subject: HistorySubject;
    /** What each version recorded: its hash, and the document of a model. */
    hashes: Map<number, string>;
    documents: Map<number, string>;
  }
  interface Chain extends Recorded {
    /** Stores the state as the next version, under the lock of the subject, as a recorder does. */
    record(options?: { action?: ChangeAction; every?: number; at?: Date }): Promise<number>;
  }

  const age = (subject: HistorySubject, version: number, createdAt: Date) =>
    db.changeVersion.updateMany({ where: { ...subject, version }, data: { createdAt } });

  /** The rows of the elements that the document has, as the application keeps them: a row that stays keeps its id. */
  const syncRows = (stored: Stored) => {
    const had = new Map(stored.rows.map((r) => [`${r.kind}:${r.key}`, r]));
    stored.rows = rowsFor(stored.document).map((r) => had.get(`${r.kind}:${r.key}`) ?? r);
  };
  const renameMetric = ({ stored }: { stored: Stored }, metric: any, name: string) => {
    stored.rows.find((r) => r.kind === 'metric' && r.key === metric.name)!.key = name;
    metric.name = name;
  };

  async function model(): Promise<Chain & { stored: Stored; definition: any }> {
    const document = salesDocument();
    const stored: Stored = { document, rows: rowsFor(document), parts: [{ id: randomUUID(), kind: 'text', title: 'Rules', text: 'Net of refunds' }] };
    const { id } = await db.semanticModel.create({ data: { name: `m-${randomUUID()}`, connectionId, databaseName: 'ventas', status: 'ready', model: document } });
    const subject = { semanticModelId: id };
    const [hashes, documents] = [new Map<number, string>(), new Map<number, string>()];
    let version = 0;
    const record: Chain['record'] = async ({ action, every = 1000, at } = {}) => {
      version += 1;
      syncRows(stored);
      await db.$transaction(async (tx) => {
        await lockSubject(tx, subject);
        const before = (await latestVersion(tx, subject))?.state ?? null;
        const { document: d, rows, parts } = copy(stored) as Stored;
        const after = modelStateOf(d, rows, parts, await lineagesFor(tx, subject, before, modelEntriesOf(d, rows, parts)));
        await putBlobs(tx, id, parts.map((p) => p.text));
        const { stateHash: hash } = await insertVersion(tx, subject, {
          version, before, after, fullCopyEvery: every, meta: { action: action ?? (before ? 'element_edited' : 'baseline'), actorUserId: userId },
        });
        hashes.set(version, hash);
        documents.set(version, stableJson(stored.document));
        await tx.semanticModel.update({ where: { id }, data: { modelVersion: version } });
      }, { timeout: 60_000 });
      if (at) await age(subject, version, at);
      return version;
    };
    return { subject, hashes, documents, record, stored, get definition() { return stored.document.semantic_model[0]; } };
  }

  async function layer(): Promise<Chain & { concepts: Map<string, { name: string; description: string }> }> {
    const { id: semanticModelId } = await db.semanticModel.create({ data: { name: `m-${randomUUID()}`, connectionId, databaseName: 'ventas', status: 'ready', model: {} } });
    const { id } = await db.ontology.create({ data: { name: `o-${randomUUID()}`, semanticModelId, status: 'ready' } });
    const root = (await db.ontologyBusinessModel.create({ data: { ontologyId: id, name: 'Ventas', version: 1 } })).id;
    const subject = { ontologyId: id };
    const concepts = new Map([[randomUUID() as string, { name: 'Client', description: 'Who buys' }]]);
    const item = (kind: HistoryItem['kind'], key: string, fragment: object, elementId: string): HistoryItem => ({
      kind, key, parentLineageId: null, elementId, side: { fragment: fragment as any, row: null },
    });
    const stateNow = (): HistoryState => ({
      items: new Map([
        [root, item('root', 'root', { name: 'Ventas' }, root)],
        ...[...concepts].map(([cid, c]) => [cid, item('concept', c.name, { ...c }, cid)] as [string, HistoryItem]),
      ]),
      order: { concepts: [...concepts.keys()] },
    });
    const hashes = new Map<number, string>();
    let version = 0;
    const record: Chain['record'] = async ({ action, every = 1000, at } = {}) => {
      version += 1;
      await db.$transaction(async (tx) => {
        await lockSubject(tx, subject);
        const before = (await latestVersion(tx, subject))?.state ?? null;
        const { stateHash: hash } = await insertVersion(tx, subject, {
          version, before, after: stateNow(), fullCopyEvery: every, meta: { action: action ?? (before ? 'concept_edited' : 'baseline'), actorUserId: userId },
        });
        hashes.set(version, hash);
        await tx.ontologyBusinessModel.update({ where: { ontologyId: id }, data: { version } });
      }, { timeout: 60_000 });
      if (at) await age(subject, version, at);
      return version;
    };
    return { subject, hashes, documents: new Map(), record, concepts };
  }

  const versionsOf = (subject: HistorySubject) => db.changeVersion.findMany({ where: { ...subject }, orderBy: { version: 'asc' } });
  const numbersOf = async (subject: HistorySubject) => (await versionsOf(subject)).map((v) => v.version);

  /** Every version left gives back the state it recorded, and the texts that it names are there. */
  async function expectReadable({ subject, hashes, documents }: Recorded) {
    const left = await versionsOf(subject);
    for (const { version } of left) {
      const state = await loadState(db, subject, version);
      expect([version, stateHash(state)]).toEqual([version, hashes.get(version)]);
      if (documents.size > 0) expect(stableJson(documentFromState(state))).toBe(documents.get(version));
    }
    if ('semanticModelId' in subject) {
      const texts = (await db.changeBlob.findMany({ where: { ...subject }, select: { sha256: true, text: true } })).sort((a, b) => a.sha256.localeCompare(b.sha256));
      for (const t of texts) expect(blobHash(t.text)).toBe(t.sha256);
      expect(texts.map((t) => t.sha256)).toEqual([...new Set(left.flatMap((v) => v.blobHashes))].sort());
    }
    return left;
  }

  // ------------------------------------------------------------- what stays

  it('with 365, keeps the day of the cut-off and deletes the millisecond before it, in UTC', async () => {
    const m = await model();
    for (const at of [daysAgo(400), new Date(CUTOFF.getTime() - 1), CUTOFF, daysAgo(1)]) {
      m.definition.metrics[0].description = at.toISOString();
      await m.record({ at });
    }
    await expect(service.purgeExpired({ now: NOW })).resolves.toEqual({
      status: 'completed', retentionDays: 365, cutoff: '2025-12-26', versions: 2, semanticModels: 1, ontologies: 0, unreadable: 0, failed: 0, complete: true,
    });
    expect((await expectReadable(m)).map((v) => v.version)).toEqual([3, 4]);
    expect(await db.auditEvent.findMany()).toEqual([
      expect.objectContaining({
        actorUserId: null, action: 'change_history.retention_purged', targetType: 'change_history',
        meta: { retentionDays: 365, cutoff: '2025-12-26', versions: 2, semanticModels: 1, ontologies: 0 },
      }),
    ]);

    // A second run finds nothing, and says nothing
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 0, complete: true });
    expect(await db.auditEvent.count()).toBe(1);
  });

  it.each([
    [0, 'disabled'],
    [7, 'settings_unavailable'],
    ['30', 'settings_unavailable'],
  ])('with a stored %p deletes nothing', async (stored, status) => {
    const m = await model();
    for (const days of [4000, 3000, 1]) await m.record({ at: daysAgo(days) });
    await store(stored);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status, versions: 0 });
    expect(await numbersOf(m.subject)).toEqual([1, 2, 3]);
    expect(await db.auditEvent.count()).toBe(0);
  });

  it('uses the stored days', async () => {
    const m = await model();
    for (const days of [32, 31, 30, 1]) await m.record({ at: daysAgo(days) });
    await store(30);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ retentionDays: 30, cutoff: '2026-11-26', versions: 2 });
    expect(await numbersOf(m.subject)).toEqual([3, 4]);
  });

  it('keeps pinned, built, before an import or a restore, and the newest, whatever their age', async () => {
    const m = await model();
    const l = await layer();
    for (let version = 1; version <= 12; version++) {
      for (const chain of [m, l]) {
        if (chain === m) m.definition.metrics[0].description = `Edit ${version}`;
        else [...l.concepts.values()][0].description = `Edit ${version}`;
        await chain.record({ at: daysAgo(3000 - version), action: version === 7 ? 'imported' : version === 10 ? 'restored' : undefined });
      }
    }
    const pins = new HistoryPinsService(db as any);
    for (const [name, { subject }] of [['model', m], ['business', l]] as const) {
      await pins.pin(name, Object.values(subject)[0], 3, 'Audit 2018', userId);
      await db.$transaction(async (tx) => {
        await storeFullCopy(tx, subject, 4);
        await tx.changeVersion.updateMany({ where: { ...subject, version: 4 }, data: { builtOntology: true } });
      });
    }
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 14, semanticModels: 1, ontologies: 1, complete: true });
    for (const chain of [m, l]) {
      // 6 and 9 are the ones before the import and the restore
      expect((await expectReadable(chain)).map((v) => v.version)).toEqual([3, 4, 6, 9, 12]);
      const between = await compareVersions(db, chain.subject, { from: 3, to: 12, ...PAGE });
      expect(between.items).toHaveLength(1);
      expect(between.items[0]).toMatchObject({ change: 'changed', before: { fragment: { description: 'Edit 3' } }, after: { fragment: { description: 'Edit 12' } } });
      await expect(loadState(db, chain.subject, 5)).rejects.toMatchObject({ name: 'HistoryVersionNotFoundError' });
    }

    // Without its name, a version goes in the next run
    await pins.unpin('model', Object.values(m.subject)[0], 3, userId);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 1 });
    expect((await expectReadable(m)).map((v) => v.version)).toEqual([4, 6, 9, 12]);
  });

  it('keeps the version that connected the data of an ontology, which lists nothing', async () => {
    const l = await layer();
    const [client] = [...l.concepts.values()];
    await l.record({ at: daysAgo(900) });
    await l.record({ at: daysAgo(800), action: 'data_connected' });
    client.description = 'Who buys a lot';
    await l.record({ at: daysAgo(700) });
    await l.record({ at: daysAgo(0) });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 2 });
    expect((await expectReadable(l)).map((v) => [v.version, v.action, v.itemCount])).toEqual([[2, 'data_connected', 0], [4, 'concept_edited', 0]]);
  });

  it('keeps the version before a kept one that lists no elements', async () => {
    const l = await layer();
    const [id, client] = [...l.concepts][0];
    await l.record({ at: daysAgo(900) });
    client.description = 'Who buys a lot';
    await l.record({ at: daysAgo(800) });
    client.name = 'c'.repeat(501); // Too long for a row of `change_items`
    client.description = 'Who buys often';
    await l.record({ at: daysAgo(1) });
    client.name = 'Customer';
    await l.record({ at: daysAgo(0) });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 1 });
    expect((await expectReadable(l)).map((v) => [v.version, v.detailOmitted])).toEqual([[2, false], [3, true], [4, true]]);
    const read = await readVersion(db, l.subject, 3, PAGE);
    expect(read.previousVersion).toBe(2);
    expect(read.items).toEqual([expect.objectContaining({ lineageId: id, previousKey: 'Client', change: 'changed' })]);

    // Without the one just before it, it does not compare with an older one
    await l.record();
    await db.changeVersion.updateMany({ where: { ...l.subject, version: 2 }, data: { pinnedAt: NOW } });
    await db.changeVersion.deleteMany({ where: { ...l.subject, version: 3 } });
    await expect(readVersion(db, l.subject, 4, PAGE)).rejects.toMatchObject({ name: 'HistoryUnreadableError' });
  });

  // ------------------------------------------------------------- random chains

  /** One random change of a model: texts, new, removed, returning and renamed elements, order, context, review rows. */
  function changeModel(m: Awaited<ReturnType<typeof model>>, random: () => number, n: number) {
    const { definition, stored } = m;
    const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)];
    const orders = definition.datasets[1];
    switch (Math.floor(random() * 9)) {
      case 0: pick<any>(definition.metrics.length ? definition.metrics : [orders]).description = `Text ${n}`; break;
      case 1: definition.metrics.push({ name: `metric_${n}`, expression: expr(`SUM(orders.amount) + ${n}`) }); break;
      case 2: definition.metrics.splice(Math.floor(random() * definition.metrics.length), 1); break;
      // Comes and goes under one name: the lineage of a removed one is looked up
      case 3: {
        const at = orders.fields.findIndex((f: any) => f.name === 'discount');
        if (at === -1) orders.fields.push(field('discount', { description: `Text ${n}` }));
        else orders.fields.splice(at, 1);
        break;
      }
      case 4: if (definition.metrics.length) renameMetric(m, pick<any>(definition.metrics), `renamed_${n}`); break;
      case 5: definition.metrics.reverse(); break;
      case 6: pick(stored.parts).text = `Rule ${Math.floor(random() * 4)}`; break;
      case 7: stored.parts.length > 1 ? stored.parts.pop() : stored.parts.push({ id: randomUUID(), kind: 'text', title: `Note ${n}`, text: `Rule ${n}` }); break;
      default: pick(stored.rows).reviewStatus = pick(['accepted', 'needs_review']);
    }
  }

  /** The same for a business layer; a long name makes a version that lists nothing. */
  function changeLayer({ concepts }: Awaited<ReturnType<typeof layer>>, random: () => number, n: number) {
    const list = [...concepts];
    const [id, concept] = list[Math.floor(random() * list.length)] ?? [];
    const kind = Math.floor(random() * 6);
    if (!concept || kind === 0) concepts.set(randomUUID(), { name: `Concept ${n}`, description: 'New' });
    else if (kind === 1) concepts.delete(id!);
    else if (kind === 2) concept.name = `${n} `.padEnd(501, 'x');
    else if (kind === 3) concept.name = `Renamed ${n}`;
    else concept.description = `Text ${n}`;
  }

  it.each(Array.from({ length: 14 }, (_, i) => i + 1))('random chains, seed %i', async (seed) => {
    const random = numbersFrom(seed);
    const m = await model();
    const l = await layer();
    // Small batches in some, so that a run stops in the middle of a chain
    limits(random() < 0.5 ? { batchVersions: 1 + Math.floor(random() * 6), batchItems: 1 + Math.floor(random() * 10) } : {});

    const ages = { m: 900, l: 900 };
    for (let n = 1; n <= 45; n++) {
      if (n > 1) {
        changeModel(m, random, n);
        changeLayer(l, random, n);
      }
      for (const [name, chain, imported] of [['m', m, 'imported'], ['l', l, 'imported']] as const) {
        ages[name] -= random() * 25;
        const roll = random();
        const version = await chain.record({
          at: daysAgo(Math.max(0, ages[name])),
          every: [5, 7, 25, 200][Math.floor(random() * 4)],
          action: n === 1 ? undefined : roll < 0.04 ? imported : roll < 0.08 ? 'restored' : undefined,
        });
        if (roll > 0.93) {
          await db.$transaction(async (tx) => {
            await storeFullCopy(tx, chain.subject, version);
            await tx.changeVersion.updateMany({ where: { ...chain.subject, version }, data: roll > 0.965 ? { pinnedAt: NOW, pinName: 'Audit' } : { builtOntology: true } });
          });
        }
      }
    }
    for (const chain of [m, l]) await expectReadable(chain);
    const before = new Map(await Promise.all([m, l].map(async (c) => [c, await versionsOf(c.subject)] as const)));
    const compared = new Map<Chain, HistoryState[]>();
    for (const c of [m, l]) {
      const states: HistoryState[] = [];
      for (const { version } of before.get(c)!) states[version] = await loadState(db, c.subject, version);
      compared.set(c, states);
    }

    // Three days in a row, each with another cut-off, and writes between them
    for (const later of [0, 120, 300]) {
      const now = new Date(NOW.getTime() + later * DAY_MS);
      await expect(service.purgeExpired({ now })).resolves.toMatchObject({ status: 'completed', unreadable: 0, failed: 0, complete: true });
      const cutoff = new Date(CUTOFF.getTime() + later * DAY_MS);
      for (const c of [m, l]) {
        const left = await expectReadable(c);
        const numbers = new Set(left.map((v) => v.version));
        const all = before.get(c)!;
        // Kept in its own right; the times of a chain only go up
        const own = (v: (typeof all)[number]) =>
          v === all.at(-1) || v.createdAt >= cutoff || v.pinnedAt !== null || v.builtOntology || v.beforeImport || v.beforeRestore;
        expect([...numbers]).toEqual(all.filter((v, i) => own(v) || (all[i + 1]?.detailOmitted && own(all[i + 1]))).map((v) => v.version));
        // Between any two that stay, the comparison is the one of before
        const [from, to] = [left[Math.floor(random() * left.length)], left[Math.floor(random() * left.length)]].map((v) => v.version);
        const { items, total } = await compareVersions(db, c.subject, { from, to, page: 1, pageSize: 500 });
        const expected = compared.get(c)!;
        if (expected[from] && expected[to]) {
          expect(total).toBe(diffStates(expected[from], expected[to]).items.length);
          expect(items).toHaveLength(total);
        }
      }
      // The next write builds on what is left
      changeModel(m, random, 1000 + later);
      changeLayer(l, random, 1000 + later);
      for (const c of [m, l]) {
        const version = await c.record({ at: now });
        before.get(c)!.push((await versionsOf(c.subject)).find((v) => v.version === version)!);
        expect((await db.changeVersion.findFirstOrThrow({ where: { ...c.subject, version } })).untrackedBefore).toBe(false);
        await expectReadable(c);
      }
    }
  });

  // ------------------------------------------------------------- reads and lineages afterwards

  it('the reads after a run: where history starts, and an element that nothing since then changed', async () => {
    const m = await model();
    const metric = (name: string) => m.definition.metrics.find((x: any) => x.name === name);
    await m.record({ at: daysAgo(900) });
    metric('customers_count').description = 'Everyone';
    await m.record({ at: daysAgo(800) }); // pinned
    m.definition.metrics.push({ name: 'new_one', expression: expr('1') });
    await m.record({ at: daysAgo(700) });
    m.definition.metrics.shift(); // net_revenue
    await m.record({ at: daysAgo(600) });
    metric('customers_count').description = 'Everyone who bought';
    await m.record({ at: daysAgo(10) });
    renameMetric(m, metric('customers_count'), 'clients_count');
    await m.record({ at: daysAgo(5) });
    await new HistoryPinsService(db as any).pin('model', Object.values(m.subject)[0], 2, 'Audit', userId);
    const [old, now] = [await loadState(db, m.subject, 2), await loadState(db, m.subject, 6)];
    expect(await historyStart(db, m.subject)).toMatchObject({ version: 1 });

    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 3 });
    await expectReadable(m);
    expect(await numbersOf(m.subject)).toEqual([2, 5, 6]);
    expect(await historyStart(db, m.subject)).toMatchObject({ version: 5, createdAt: daysAgo(10) });

    const timeline = async (state: HistoryState, key: string, page = PAGE, kind = 'metric') => {
      const { items, ...rest } = await readTimeline(db, m.subject, itemByKey(state, kind, key).lineageId, page);
      return { ...rest, entries: items.map((e) => [e.version, e.change]) };
    };
    // Added in a version that is gone, and the same since
    expect(await timeline(now, 'new_one')).toMatchObject({ exists: true, total: 1, entries: [[5, 'unchanged']] });
    // Changed on both sides of the gap
    expect(await timeline(now, 'clients_count')).toMatchObject({ exists: true, key: 'clients_count', total: 3, entries: [[6, 'changed'], [5, 'changed'], [2, 'changed']] });
    expect(await timeline(now, 'clients_count', { page: 2, pageSize: 2 })).toMatchObject({ total: 3, entries: [[2, 'changed']] });
    // Removed in a version that is gone: known only from the version kept alone
    expect(await timeline(old, 'net_revenue')).toMatchObject({ exists: false, key: 'net_revenue', total: 1, entries: [[2, 'unchanged']] });
    // Never touched
    expect(await timeline(now, 'customers.region', PAGE, 'field')).toMatchObject({ exists: true, total: 1, entries: [[5, 'unchanged']] });

    const { items } = await readVersion(db, m.subject, 5, PAGE);
    expect(items).toEqual([expect.objectContaining({ key: 'customers_count', change: 'changed' })]);
  });

  it('an element that returns keeps its lineage while its removal is recorded, and gets a new one after that', async () => {
    const m = await model();
    await m.record({ at: daysAgo(900) });
    const first = itemByKey(await loadState(db, m.subject, 1), 'metric', 'net_revenue').lineageId;
    const [metric] = m.definition.metrics.splice(0, 1);
    await m.record({ at: daysAgo(10) });
    await service.purgeExpired({ now: NOW });
    m.definition.metrics.push(metric);
    await m.record({ at: daysAgo(9) });
    expect(itemByKey(await loadState(db, m.subject, 3), 'metric', 'net_revenue').lineageId).toBe(first);

    m.definition.metrics.pop();
    await m.record({ at: daysAgo(8) });
    await m.record({ at: daysAgo(7) });
    await service.purgeExpired({ now: new Date(NOW.getTime() + 358 * DAY_MS) });
    expect(await numbersOf(m.subject)).toEqual([5]);
    m.definition.metrics.push(metric);
    await m.record();
    expect(itemByKey(await loadState(db, m.subject, 6), 'metric', 'net_revenue').lineageId).not.toBe(first);
    await expectReadable(m);
  });

  // ------------------------------------------------------------- limits, damage, concurrency

  it('deletes a long chain in batches and stops at the limit of a run; the next run goes on', async () => {
    const m = await model();
    for (let n = 1; n <= 20; n++) {
      m.definition.metrics[0].description = `Edit ${n}`;
      await m.record({ at: daysAgo(900 - n), every: 1000 });
    }
    limits({ versions: 8, batchVersions: 3 });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 8, semanticModels: 1, complete: false });
    expect((await expectReadable(m)).map((v) => v.version)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 8, complete: false });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 3, complete: true });
    expect((await expectReadable(m)).map((v) => v.version)).toEqual([20]);
  });

  it('takes the subjects of a run up to the limit, others on the next', async () => {
    for (let i = 0; i < 3; i++) {
      const m = await model();
      for (const days of [900, 800]) await m.record({ at: daysAgo(days) });
    }
    limits({ subjects: 2 });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 2, semanticModels: 2, complete: false });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 1, semanticModels: 1, complete: true });
  });

  it('leaves a subject alone when a version to keep cannot be read back, and goes on with the others', async () => {
    const [bad, good] = [await model(), await model()];
    for (const m of [bad, good]) {
      for (let n = 1; n <= 6; n++) {
        m.definition.metrics[0].description = `SECRET ${n}`;
        await m.record({ at: daysAgo(n < 5 ? 900 : 1) });
      }
    }
    await db.changeItem.deleteMany({ where: { version: { ...bad.subject, version: 3 } } });
    limits({ batchVersions: 1 });
    // What version 3 changed was changed again: from 4 on nothing is lost. So damage 5, the first to keep, too
    await db.changeVersion.updateMany({ where: { ...bad.subject, version: 5 }, data: { stateHash: 'sha256:other' } });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 4, semanticModels: 1, unreadable: 1, complete: false });
    expect(await numbersOf(bad.subject)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(await db.changeSnapshot.count({ where: { version: { ...bad.subject } } })).toBe(1);
    expect((await expectReadable(good)).map((v) => v.version)).toEqual([5, 6]);
    expect(logged.filter((l) => l.startsWith('error'))).toEqual([
      expect.stringContaining(`semantic model ${Object.values(bad.subject)[0]} as it is: HISTORY_UNREADABLE, version 5 (hash_differs)`),
    ]);
    expect(logged.join('\n') + JSON.stringify(await db.auditEvent.findMany())).not.toMatch(/SECRET|Audit|sum\(/i);
  });

  it('leaves a model and an ontology that are being deleted', async () => {
    const [m, l] = [await model(), await layer()];
    for (const c of [m, l]) for (const days of [900, 800, 1]) await c.record({ at: daysAgo(days) });
    await db.semanticModel.update({ where: { id: Object.values(m.subject)[0] }, data: { status: 'deleting' } });
    await db.ontology.update({ where: { id: Object.values(l.subject)[0] }, data: { status: 'deleting' } });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 0, failed: 0 });
    for (const c of [m, l]) expect(await numbersOf(c.subject)).toEqual([1, 2, 3]);
  });

  it.each(['model', 'business'] as const)('waits for a write of the %s that is going on, and sees what it did', async (name) => {
    const chain: Chain = name === 'model' ? await model() : await layer();
    for (const days of [900, 800, 700, 1]) await chain.record({ at: daysAgo(days) });
    let commit!: () => void;
    let holding!: () => void;
    const held = new Promise<void>((resolve) => (holding = resolve));
    const release = new Promise<void>((resolve) => (commit = resolve));
    const write = db.$transaction(async (tx: Prisma.TransactionClient) => {
      await lockSubject(tx, chain.subject);
      await storeFullCopy(tx, chain.subject, 2);
      await tx.changeVersion.updateMany({ where: { ...chain.subject, version: 2 }, data: { pinnedAt: NOW, pinName: 'Audit' } });
      holding();
      await release;
    }, { timeout: 60_000 });
    await held;
    let done = false;
    const run = service.purgeExpired({ now: NOW }).finally(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(done).toBe(false);
    commit();
    await write;
    await expect(run).resolves.toMatchObject({ versions: 2, failed: 0 });
    expect((await expectReadable(chain)).map((v) => v.version)).toEqual([2, 4]);
  });

  it('writes and pins at the same moment as two runs: nothing is lost', async () => {
    const m = await model();
    for (let n = 1; n <= 30; n++) {
      m.definition.metrics[0].description = `Edit ${n}`;
      await m.record({ at: daysAgo(900 - n) });
    }
    limits({ batchVersions: 2 });
    const other = new ChangeHistoryRetentionService(db as any, new SystemSettingsService(db as any));
    const pins = new HistoryPinsService(db as any);
    const id = Object.values(m.subject)[0];
    const [one, two, pinned] = await Promise.all([
      service.purgeExpired({ now: NOW }),
      other.purgeExpired({ now: NOW }),
      Promise.all([5, 15, 25].map((v) => pins.pin('model', id, v, 'Audit', userId).then(() => v, (e) => (expect(e.getStatus()).toBe(404), null)))),
      (async () => {
        for (let n = 31; n <= 36; n++) {
          m.definition.metrics[0].description = `Edit ${n}`;
          await m.record();
        }
      })(),
    ]);
    expect([one, two]).toEqual([expect.objectContaining({ status: 'completed', failed: 0, unreadable: 0 }), expect.objectContaining({ status: 'completed', failed: 0, unreadable: 0 })]);
    await service.purgeExpired({ now: NOW });
    const left = (await expectReadable(m)).map((v) => v.version);
    expect(left).toEqual([...pinned.filter((v) => v !== null), 31, 32, 33, 34, 35, 36]);
  });

  it('counts what is stored', async () => {
    expect(await readHistoryStats(db)).toMatchObject({ versions: 0, semanticModels: 0, ontologies: 0, pinnedVersions: 0 });
    const [m, l] = [await model(), await layer()];
    for (const c of [m, m, m, l]) await c.record();
    await new HistoryPinsService(db as any).pin('model', Object.values(m.subject)[0], 2, 'Audit', userId);
    const stats = await readHistoryStats(db);
    expect(stats).toEqual({ versions: 4, semanticModels: 1, ontologies: 1, pinnedVersions: 1, bytes: expect.any(Number) });
    expect(stats.bytes).toBeGreaterThan(8192);
  });
});
