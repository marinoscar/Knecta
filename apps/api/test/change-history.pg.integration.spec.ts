/**
 * CH.2 (#1163): the store of change history on a real PostgreSQL. Versions are
 * recorded as a recorder will do it, each inside a transaction, from rows read
 * back from the database, and every one must rebuild to what it recorded.
 *
 * Runs only when CHANGE_HISTORY_IT_DATABASE names a throwaway database with all
 * migrations applied.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  getBlobs,
  HistoryUnreadableError,
  HistoryVersionNotFoundError,
  insertVersion,
  latestVersion,
  lineagesFor,
  loadState,
  markVersion,
  MAX_LISTED_ITEMS,
  putBlobs,
  storeFullCopy,
  type InsertedVersion,
} from '../src/change-history/change-store';
import { emptyState, type ChangeAction, type ChangeMeta, type HistoryState } from '../src/change-history/change-types';
import {
  blobHash,
  contextFromState,
  documentFromState,
  MODEL_CONTEXT_SELECT,
  MODEL_ELEMENT_SELECT,
  modelEntriesOf,
  modelStateOf,
} from '../src/change-history/model-state';
import { diffStates } from '../src/change-history/diff';
import { stateHash } from '../src/change-history/rebuild';
import { copy, field, itemByKey, rowsFor, salesDocument } from '../src/change-history/__tests__/fixtures';
import { stableJson } from '../src/semantic-models/elements/element-document';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Change history (PostgreSQL integration, #1163)', () => {
  jest.setTimeout(120_000);
  let db: PrismaClient;
  let userId: string;
  let connectionId: string;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    db = new PrismaClient({
      datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`,
    });
    userId = (await db.user.create({ data: { email: `ch1163-${randomUUID()}@example.test`, displayName: 'Lucía Herrera' } })).id;
    connectionId = (await db.dataConnection.create({ data: { name: `ch1163-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
  });

  afterAll(async () => {
    await db.semanticModel.deleteMany({ where: { connectionId } });
    await db.dataConnection.delete({ where: { id: connectionId } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  });

  /** A model as the application stores it: the document, a row for each element, two context parts. */
  async function model(document: any = salesDocument()) {
    const { id } = await db.semanticModel.create({ data: { name: `ch1163-${randomUUID()}`, connectionId, databaseName: 'db', status: 'ready', model: document } });
    await db.semanticModelElement.createMany({ data: rowsFor(document).map(({ kind, key, id: rowId }) => ({ id: rowId, semanticModelId: id, kind: kind as any, key })) });
    await db.semanticModelContextPart.createMany({
      data: ['Net of refunds', 'A client is who buys'].map((text, position) => ({ semanticModelId: id, position, title: `note ${position}`, text })),
    });
    return id;
  }

  async function read(tx: Prisma.TransactionClient, semanticModelId: string, previous: HistoryState | null) {
    const { model: document } = await tx.semanticModel.findUniqueOrThrow({ where: { id: semanticModelId } });
    const rows = await tx.semanticModelElement.findMany({ where: { semanticModelId }, select: MODEL_ELEMENT_SELECT, orderBy: [{ kind: 'asc' }, { key: 'asc' }] });
    const parts = await tx.semanticModelContextPart.findMany({ where: { semanticModelId }, select: MODEL_CONTEXT_SELECT, orderBy: { position: 'asc' } });
    const lineageOf = await lineagesFor(tx, { semanticModelId }, previous, modelEntriesOf(document, rows, parts));
    return { state: modelStateOf(document, rows, parts, lineageOf), texts: parts.map((p) => p.text) };
  }

  /** One recorded write, in one transaction: before, the write, after, the version. */
  const record = (
    semanticModelId: string,
    version: number,
    write: (tx: Prisma.TransactionClient) => Promise<unknown> = async () => undefined,
    { start, every = 25, ...meta }: Partial<ChangeMeta> & { start?: 'baseline' | 'created'; every?: number } = {},
  ): Promise<InsertedVersion & { state: HistoryState }> =>
    db.$transaction(
      async (tx) => {
        const subject = { semanticModelId };
        const previous = await latestVersion(tx, subject);
        const before = start === 'created' ? emptyState() : start ? null : (await read(tx, semanticModelId, previous!.state)).state;
        await write(tx);
        const { state, texts } = await read(tx, semanticModelId, before);
        await putBlobs(tx, semanticModelId, texts);
        const action: ChangeAction = start ?? 'element_edited';
        const inserted = await insertVersion(tx, subject, { version, before, after: state, fullCopyEvery: every, meta: { action, actorUserId: userId, ...meta } });
        return { ...inserted, state };
      },
      { timeout: 60_000 },
    );

  const edit = (id: string, change: (definition: any, document: any) => void) => async (tx: Prisma.TransactionClient) => {
    const { model: document } = await tx.semanticModel.findUniqueOrThrow({ where: { id } });
    change((document as any).semantic_model[0], document);
    await tx.semanticModel.update({ where: { id }, data: { model: document as Prisma.InputJsonValue } });
  };
  const versionOf = (semanticModelId: string, version: number) =>
    db.changeVersion.findUniqueOrThrow({ where: { semanticModelId_version: { semanticModelId, version } }, include: { items: true, snapshot: { select: { rawBytes: true } } } });
  const documentOf = async (id: string) => (await db.semanticModel.findUniqueOrThrow({ where: { id } })).model;

  it('records a baseline and the writes after it, and rebuilds each', async () => {
    const id = await model();
    const base = await record(id, 7, undefined, { start: 'baseline' });
    expect(base).toMatchObject({ itemCount: 0, fullCopy: true, untrackedBefore: false, detailOmitted: false });
    const documents = [await documentOf(id)];
    const states = [base.state];

    const steps: [(tx: Prisma.TransactionClient) => Promise<unknown>, Partial<ChangeMeta>][] = [
      [edit(id, (m) => (m.metrics[0].description = 'Without refunds')), { reason: ` ${'r'.repeat(600)}`, runId: randomUUID() }],
      [
        async (tx) => {
          await edit(id, (m) => m.datasets.reverse())(tx);
          await tx.semanticModelContextPart.updateMany({ where: { semanticModelId: id, position: 1 }, data: { text: 'A client has an order' } });
        },
        {},
      ],
      [
        (tx) =>
          tx.semanticModelElement.updateMany({
            where: { semanticModelId: id, key: 'net_revenue' },
            data: { reviewStatus: 'accepted', decidedByUserId: userId, decidedAt: new Date(), evidence: { rows: 3 } },
          }),
        { action: 'element_reviewed' },
      ],
      [edit(id, (m, d) => ((d['x-new'] = { a: null }), m.metrics.splice(1, 0, { description: 'no name' }))), {}],
    ];
    for (const [i, [write, meta]] of steps.entries()) {
      const inserted = await record(id, 8 + i, write, meta);
      expect(inserted).toMatchObject({ fullCopy: false, untrackedBefore: false, detailOmitted: false });
      documents.push(await documentOf(id));
      states.push(inserted.state);
    }

    for (const [i, state] of states.entries()) {
      const rebuilt = await loadState(db, { semanticModelId: id }, 7 + i);
      expect(stateHash(rebuilt)).toBe((await versionOf(id, 7 + i)).stateHash);
      expect(stableJson(documentFromState(rebuilt))).toBe(stableJson(documents[i]));
      expect(rebuilt.order).toEqual(state.order);
      expect([...rebuilt.items.keys()].sort()).toEqual([...state.items.keys()].sort());
    }

    const edited = await versionOf(id, 8);
    expect(edited).toMatchObject({ action: 'element_edited', actorUserId: userId, itemCount: 1, listOrder: null, snapshot: null, reason: ` ${'r'.repeat(499)}` });
    expect(edited.items).toMatchObject([{ kind: 'metric', key: 'net_revenue', change: 'changed', fields: ['description'], previousKey: null }]);
    expect(edited.summary).toEqual({
      counts: { metric: { added: 0, changed: 1, removed: 0, affected: 0 } },
      labels: [{ kind: 'metric', key: 'net_revenue', fields: ['description'] }],
    });
    expect((await versionOf(id, 9)).listOrder).toEqual({ datasets: [...states[0].order.datasets].reverse() });
    expect(itemByKey(await loadState(db, { semanticModelId: id }, 10), 'metric', 'net_revenue').side.row).toMatchObject({ decidedByUserId: userId, evidence: { rows: 3 } });
  });

  it('keeps context texts apart, once each, and names them on the versions that need them', async () => {
    const id = await model();
    await record(id, 1, undefined, { start: 'created' });
    await record(id, 2, (tx) => tx.semanticModelContextPart.updateMany({ where: { semanticModelId: id, position: 0 }, data: { text: 'Gross' } }));
    await record(id, 3, (tx) => tx.semanticModelContextPart.updateMany({ where: { semanticModelId: id, position: 0 }, data: { text: 'Net of refunds' } }));

    const [net, client, gross] = ['Net of refunds', 'A client is who buys', 'Gross'].map(blobHash);
    expect((await db.changeBlob.findMany({ where: { semanticModelId: id } })).map((b) => b.sha256).sort()).toEqual([net, client, gross].sort());
    expect((await versionOf(id, 1)).blobHashes).toEqual([net, client].sort());
    expect((await versionOf(id, 2)).blobHashes).toEqual([net, gross].sort());
    const parts = contextFromState(await loadState(db, { semanticModelId: id }, 2));
    const texts = await getBlobs(db, id, [...parts.map((p) => p.blob), 'f'.repeat(64)]);
    expect(parts.map((p) => texts.get(p.blob))).toEqual(['Gross', 'A client is who buys']);
    expect(texts.size).toBe(2);
  });

  it('a new model lists every element as added; each Nth version has a full copy', async () => {
    const id = await model();
    const created = await record(id, 1, undefined, { start: 'created' });
    expect(created.itemCount).toBe(created.state.items.size);
    expect((await versionOf(id, 1)).items.every((i) => i.change === 'added' && i.before === null)).toBe(true);
    const copies: number[] = [];
    for (let v = 2; v <= 7; v++) if ((await record(id, v, edit(id, (m) => (m.description = `v${v}`)), { every: 3 })).fullCopy) copies.push(v);
    expect(copies).toEqual([3, 6]);
  });

  it('an element that was removed and comes back keeps its lineage, with a new row', async () => {
    const id = await model();
    const { state } = await record(id, 1, undefined, { start: 'baseline' });
    const metric = itemByKey(state, 'metric', 'net_revenue').lineageId;
    let fragment: any;
    await record(id, 2, async (tx) => {
      await edit(id, (m) => ([fragment] = m.metrics.splice(0, 1)))(tx);
      await tx.semanticModelElement.deleteMany({ where: { semanticModelId: id, key: 'net_revenue' } });
    });
    await record(id, 3, edit(id, (m) => (m.description = 'between')));
    const back = await record(id, 4, async (tx) => {
      await edit(id, (m) => m.metrics.push(copy(fragment)))(tx);
      await tx.semanticModelElement.create({ data: { semanticModelId: id, kind: 'metric', key: 'net_revenue' } });
    });
    expect(itemByKey(back.state, 'metric', 'net_revenue').lineageId).toBe(metric);

    // Renamed since: its old name, used again, is another element
    const renamed = await record(id, 5, async (tx) => {
      await edit(id, (m) => (m.metrics.find((x: any) => x.name === 'net_revenue').name = 'revenue'))(tx);
      await tx.semanticModelElement.updateMany({ where: { semanticModelId: id, key: 'net_revenue' }, data: { key: 'revenue' } });
    });
    expect(itemByKey(renamed.state, 'metric', 'revenue').lineageId).toBe(metric);
    expect((await versionOf(id, 5)).items).toMatchObject([{ key: 'revenue', previousKey: 'net_revenue', fields: ['name'] }]);
    const another = await record(id, 6, async (tx) => {
      await edit(id, (m) => m.metrics.push(copy(fragment)))(tx);
      await tx.semanticModelElement.create({ data: { semanticModelId: id, kind: 'metric', key: 'net_revenue' } });
    });
    expect(itemByKey(another.state, 'metric', 'net_revenue').lineageId).not.toBe(metric);
    await loadState(db, { semanticModelId: id }, 6);
  });

  it('a write that nobody recorded is said on the next version, which has a full copy', async () => {
    const id = await model();
    await record(id, 1, undefined, { start: 'baseline' });
    await db.$transaction((tx) => edit(id, (m) => (m.description = 'by hand'))(tx));
    const next = await record(id, 3, edit(id, (m) => (m.metrics[0].description = 'recorded')));
    expect(next).toMatchObject({ untrackedBefore: true, fullCopy: true, itemCount: 1 });
    expect((await versionOf(id, 3)).items).toMatchObject([{ key: 'net_revenue' }]);
    expect(stableJson(documentFromState(await loadState(db, { semanticModelId: id }, 3)))).toBe(stableJson(await documentOf(id)));
    expect(stateHash(await loadState(db, { semanticModelId: id }, 1))).toBe((await versionOf(id, 1)).stateHash);
  });

  it('an import and a restore keep and mark the version before them', async () => {
    const id = await model();
    await record(id, 1, undefined, { start: 'baseline' });
    await record(id, 2, edit(id, (m) => (m.description = 'two')));
    await record(id, 3, edit(id, (m) => (m.description = 'three')), { action: 'imported', fileName: 'ventas.yaml' });
    await record(id, 4, edit(id, (m) => (m.description = 'four')));
    await record(id, 5, edit(id, (m) => (m.description = 'two')), { action: 'restored', restoredFromVersion: 2 });
    const marks = await Promise.all([1, 2, 3, 4, 5].map((v) => versionOf(id, v)));
    expect(marks.map((v) => [v.beforeImport, v.beforeRestore, v.snapshot !== null])).toEqual([
      [false, false, true],
      [true, false, true],
      [false, false, true],
      [false, true, true],
      [false, false, true],
    ]);
    expect(marks[2].fileName).toBe('ventas.yaml');
    expect(marks[4].restoredFromVersion).toBe(2);
    expect(marks[4].stateHash).toBe(marks[1].stateHash);

    await markVersion(db, { semanticModelId: id }, 4, { builtOntology: true });
    expect(await versionOf(id, 4)).toMatchObject({ builtOntology: true, beforeRestore: true });
  });

  it('above the limit lists nothing, and holds the change in two full copies', async () => {
    const id = await model();
    await record(id, 1, undefined, { start: 'baseline' });
    await record(id, 2, edit(id, (m) => (m.description = 'two')));
    const names = Array.from({ length: MAX_LISTED_ITEMS + 1 }, (_, i) => `c${i}`);
    const big = await record(id, 3, edit(id, (m) => m.datasets.find((d: any) => d.name === 'notes').fields.push(...names.map((n) => field(n)))));
    expect(big).toMatchObject({ detailOmitted: true, fullCopy: true, itemCount: names.length });
    const row = await versionOf(id, 3);
    expect(row.items).toEqual([]);
    expect(row.listOrder).toBeNull();
    expect(row.summary).toMatchObject({ counts: { field: { added: names.length } } });
    expect((await versionOf(id, 2)).snapshot).not.toBeNull();
    await record(id, 4, edit(id, (m) => (m.description = 'four')));
    for (const v of [2, 3, 4]) await loadState(db, { semanticModelId: id }, v);
  });

  it('never gives a state that is not the one recorded', async () => {
    const id = await model();
    const subject = { semanticModelId: id };
    await record(id, 1, undefined, { start: 'baseline' });
    for (const v of [2, 3]) await record(id, v, edit(id, (m) => (m.metrics[0].description = `v${v}`)));
    const [item] = (await versionOf(id, 2)).items;
    const refused = (version: number, reason: string) =>
      expect(loadState(db, subject, version)).rejects.toMatchObject({ name: 'HistoryUnreadableError', version, reason });

    await db.changeItem.update({ where: { id: item.id }, data: { after: { ...(item.after as any), fragment: { name: 'net_revenue', description: 'forged' } } } });
    await refused(2, 'hash_differs');
    // Version 3 replaced the metric, so it is whole again
    await loadState(db, subject, 3);
    await expect(storeFullCopy(db, subject, 2)).rejects.toBeInstanceOf(HistoryUnreadableError);

    const { id: first } = await versionOf(id, 1);
    await db.changeSnapshot.update({ where: { versionId: first }, data: { data: Buffer.from('broken') } });
    await refused(3, 'snapshot_unreadable');
    await db.changeSnapshot.delete({ where: { versionId: first } });
    await refused(3, 'no_full_copy');
    await expect(loadState(db, subject, 9)).rejects.toBeInstanceOf(HistoryVersionNotFoundError);

    // Writing goes on, and the new version can be read
    expect(await latestVersion(db, subject)).toEqual({ version: 3, state: null });
    const next = await record(id, 4, edit(id, (m) => (m.metrics[0].description = 'v4')), { action: 'imported' });
    expect(next.fullCopy).toBe(true);
    await loadState(db, subject, 4);
  });

  it('gives an older version a full copy on request, once', async () => {
    const id = await model();
    const subject = { semanticModelId: id };
    await record(id, 1, undefined, { start: 'baseline' });
    for (const v of [2, 3]) await record(id, v, edit(id, (m) => (m.description = `v${v}`)));
    await storeFullCopy(db, subject, 2);
    await storeFullCopy(db, subject, 2);
    const two = await versionOf(id, 2);
    expect(two.snapshot).not.toBeNull();
    expect(two.blobHashes).toHaveLength(2);
    // What retention needs: the versions below the full copy are not read any more
    await db.changeVersion.delete({ where: { semanticModelId_version: { semanticModelId: id, version: 1 } } });
    for (const v of [2, 3]) await loadState(db, subject, v);
  });

  it('refuses a number that is not above the last, and rolls back with its write', async () => {
    const id = await model();
    await record(id, 5, undefined, { start: 'baseline' });
    const document = stableJson(await documentOf(id));
    for (const v of [4, 5]) await expect(record(id, v, edit(id, (m) => (m.description = 'lost')))).rejects.toThrow(/cannot follow/);
    await expect(record(id, 6, undefined, { start: 'baseline' })).rejects.toThrow(/cannot follow/);
    expect(stableJson(await documentOf(id))).toBe(document);
    expect(await db.changeVersion.count({ where: { semanticModelId: id } })).toBe(1);
  });

  it('keeps the history of an ontology apart from that of a model', async () => {
    const id = await model();
    await record(id, 1, undefined, { start: 'baseline' });
    const { id: ontologyId } = await db.ontology.create({ data: { name: `ch1163-${id}`, semanticModelId: id, status: 'ready' } });
    const concept = (name: string): HistoryState => ({
      items: new Map([[lineage, { kind: 'concept', key: name, parentLineageId: null, elementId: null, side: { fragment: { name }, row: null } }]]),
      order: { concepts: [lineage] },
    });
    const lineage = randomUUID();
    const write = (version: number, before: HistoryState | null, after: HistoryState) =>
      insertVersion(db, { ontologyId }, { version, before, after, fullCopyEvery: 25, meta: { action: before ? 'concept_edited' : 'baseline', actorUserId: null } as ChangeMeta });
    await write(1, null, concept('Customer'));
    await write(2, concept('Customer'), concept('Client'));
    expect([...(await loadState(db, { ontologyId }, 2)).items.values()][0].key).toBe('Client');
    expect((await latestVersion(db, { semanticModelId: id }))!.version).toBe(1);
    await db.ontology.delete({ where: { id: ontologyId } });
    expect(await db.changeItem.count({ where: { lineageId: lineage } })).toBe(0);
    expect(await db.changeVersion.count({ where: { semanticModelId: id } })).toBe(1);
  });

  it('a version stays when the person who made it is deleted, and goes with its model', async () => {
    const id = await model();
    const person = await db.user.create({ data: { email: `ch1163-${randomUUID()}@example.test`, displayName: 'Mateo Rivas' } });
    await record(id, 1, undefined, { start: 'baseline', actorUserId: person.id });
    await db.changeVersion.updateMany({ where: { semanticModelId: id }, data: { pinName: 'Close of year', pinnedByUserId: person.id } });
    await db.user.delete({ where: { id: person.id } });
    const version = await versionOf(id, 1);
    expect(version).toMatchObject({ actorUserId: null, pinnedByUserId: null, pinName: 'Close of year' });
    await db.semanticModel.delete({ where: { id } });
    expect(await db.changeSnapshot.count({ where: { versionId: version.id } })).toBe(0);
    expect(await db.changeBlob.count({ where: { semanticModelId: id } })).toBe(0);
  });

  it('stores the same item rows as Prisma does, whatever the texts hold (#1178)', async () => {
    const subject = { semanticModelId: await model() };
    const texts = [
      '', ' ', `it's "quoted" and \\"escaped\\"`, 'back\\slash \\\\ \\n \\u0000 \\', 'line\nbreak\r\n\ttab \b\f\u0001\u001f\u007f', '{"a":[1,null]}', '[]', 'null',
      "'; DROP TABLE change_items; --", '$1 ${2} %s :name ::uuid ?', 'Año, señal, Ω, 数据, \u2028\u2029, \u00a0, \ufeff', '👩‍👩‍👧 𝒳', 'x'.repeat(2_000_000), '"\\ñ👩'.repeat(50_000),
    ];
    const row = (extra: object = {}) => ({
      origin: 'user', reviewStatus: 'needs_review', checkStatus: 'not_checked', reasonCode: null, inModel: true, editedByUser: false,
      proposal: null, evidence: {}, decidedByUserId: null, decidedAt: null, ...extra,
    });
    /** Every text as a key and as a value, beside nulls, numbers, empty and nested values; more rows than one statement takes. */
    const state = (change: number): HistoryState => ({
      order: {},
      items: new Map(
        Array.from({ length: 1200 }, (_, i) => {
          const text = texts[i % texts.length];
          const short = [...text].slice(0, 450).join('');
          const fragment = i % 7 === 0 ? null : {
            [`k ${short}`]: i < texts.length ? text : short, description: `v${change}`, nothing: null, list: [null, [], {}, '', short], yes: true, no: false,
            numbers: [0, -1, 1.5, 0.1, 1e-7, 1e21, Number.MAX_SAFE_INTEGER, 5e-324],
          };
          return [
            lineages[i],
            {
              kind: 'field', key: `${change} ${short} ${i}`, parentLineageId: i % 2 ? lineages[0] : null, elementId: i % 3 ? lineages[i] : null,
              side: { fragment, row: i % 5 === 0 && fragment ? null : row({ proposal: i % 4 ? { fragment: { note: short, none: null } } : null, evidence: { change } }) },
            },
          ] as const;
        }).filter((_, i) => i % 100 !== change),
      ) as HistoryState['items'],
    });
    const lineages = Array.from({ length: 1200 }, () => randomUUID());
    const [before, after] = [state(1), state(2)];
    const write = (version: number, was: HistoryState | null, now: HistoryState) =>
      insertVersion(db, subject, { version, before: was, after: now, fullCopyEvery: 25, meta: { action: was ? 'element_edited' : 'baseline', actorUserId: null } });
    await write(1, null, before);
    const { id } = await write(2, before, after);

    // As it was done before #1178, and as a client of Prisma would do it
    const { items } = diffStates(before, after);
    expect(new Set(items.map((i) => i.change))).toEqual(new Set(['added', 'removed', 'changed']));
    const { id: reference } = await db.changeVersion.create({ data: { ...subject, version: 3, action: 'element_edited', stateHash: 'none' } });
    const side = (value: unknown) => (value ? (value as Prisma.InputJsonValue) : Prisma.DbNull);
    for (let i = 0; i < items.length; i += 100) {
      await db.changeItem.createMany({ data: items.slice(i, i + 100).map((item) => ({ versionId: reference, ...item, before: side(item.before), after: side(item.after) })) });
    }
    // PostgreSQL compares: a null of the column is not a null inside the JSON
    const differing = (from: string, to: string) => db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (
        SELECT kind, lineage_id, parent_lineage_id, element_id, key, previous_key, change, fields, before, after, before::text AS b, after::text AS a FROM change_items WHERE version_id = ${from}::uuid
        EXCEPT ALL
        SELECT kind, lineage_id, parent_lineage_id, element_id, key, previous_key, change, fields, before, after, before::text, after::text FROM change_items WHERE version_id = ${to}::uuid
      ) t`;
    expect(await db.changeItem.count({ where: { versionId: id } })).toBe(items.length);
    expect(await db.changeItem.count({ where: { versionId: reference } })).toBe(items.length);
    expect(await differing(id, reference)).toEqual([{ n: 0 }]);
    expect(await differing(reference, id)).toEqual([{ n: 0 }]);
    const nulls = await db.$queryRaw<{ change: string; no_before: boolean; no_after: boolean }[]>`
      SELECT DISTINCT change::text, before IS NULL AS no_before, after IS NULL AS no_after FROM change_items WHERE version_id = ${id}::uuid ORDER BY 1`;
    expect(nulls).toEqual([
      { change: 'added', no_before: true, no_after: false },
      { change: 'changed', no_before: false, no_after: false },
      { change: 'removed', no_before: false, no_after: true },
    ]);
    // And what was stored rebuilds to the state, checked against its hash
    await db.changeVersion.delete({ where: { id: reference } });
    expect(stableJson([...(await loadState(db, subject, 2)).items].sort())).toBe(stableJson([...after.items].sort()));
  });

  it('keeps a number exactly, so its version can be rebuilt (#1178)', async () => {
    // `createMany` rounds a number of 17 digits, which a document written as SQL can hold: the hash then differed
    const subject = { semanticModelId: await model() };
    const lineage = randomUUID();
    const state = (numbers: number[]): HistoryState => ({
      items: new Map([[lineage, { kind: 'metric', key: 'ratio', parentLineageId: null, elementId: null, side: { fragment: { numbers }, row: null } }]]),
      order: { metrics: [lineage] },
    });
    const exact = [0.30000000000000004, 123456789012345680000, 1.7976931348623157e308];
    const meta: ChangeMeta = { action: 'element_edited', actorUserId: null };
    await insertVersion(db, subject, { version: 1, before: null, after: state([1]), fullCopyEvery: 25, meta: { ...meta, action: 'baseline' } });
    await insertVersion(db, subject, { version: 2, before: state([1]), after: state(exact), fullCopyEvery: 25, meta });
    expect((await loadState(db, subject, 2)).items.get(lineage)!.side.fragment).toEqual({ numbers: exact });
  });

  it('a version belongs to one model or one ontology', async () => {
    const data = { version: 1, action: 'baseline', stateHash: 'x' };
    await expect(db.changeVersion.create({ data })).rejects.toThrow(/change_versions_subject_check/);
  });
});
