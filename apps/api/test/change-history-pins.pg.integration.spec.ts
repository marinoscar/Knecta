/**
 * CH.9 (#1170): pinned versions of both layers, and the model version that an
 * ontology build keeps, on a real PostgreSQL. Neo4j is a stub.
 *
 * Runs only when CHANGE_HISTORY_PINS_IT_DATABASE names a throwaway database
 * with all migrations applied.
 */
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { insertVersion, loadState } from '../src/change-history/change-store';
import type { HistoryItem, HistoryState, HistorySubject } from '../src/change-history/change-types';
import { HistoryPinsService, type PinLayer } from '../src/change-history/history-pins.service';
import { documentFromState } from '../src/change-history/model-state';
import { stateHash } from '../src/change-history/rebuild';
import { copy, read, rowsFor, salesDocument, type Stored } from '../src/change-history/__tests__/fixtures';
import { OntologyBuildService } from '../src/ontologies/build/ontology-build.service';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { lockModelUnlessDeleting } from '../src/semantic-models/deletion/model-deletion-guard';
import { stableJson } from '../src/semantic-models/elements/element-document';
import { fakeGraphFence } from './helpers/graph-fence';
import { openAccess } from './helpers/open-access';

const database = process.env.CHANGE_HISTORY_PINS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Pins and built versions of change history (PostgreSQL integration, #1170)', () => {
  jest.setTimeout(60_000);
  let db: PrismaClient;
  let prisma: PrismaService;
  let pins: HistoryPinsService;
  let lucia: string;
  let javier: string;
  let connectionId: string;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    db = new PrismaClient({
      datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`,
    });
    prisma = db as unknown as PrismaService;
    pins = new HistoryPinsService(prisma);
    const person = async (displayName: string) => (await db.user.create({ data: { email: `ch1170-${randomUUID()}@example.test`, displayName } })).id;
    [lucia, javier] = [await person('Lucía Herrera'), await person('Javier Castillo')];
    connectionId = (await db.dataConnection.create({ data: { name: `ch1170-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await db.ontology.deleteMany({ where: { semanticModel: { connectionId } } });
    await db.semanticModel.deleteMany({ where: { connectionId } });
    await db.dataConnection.delete({ where: { id: connectionId } });
    await db.auditEvent.deleteMany({ where: { actorUserId: { in: [lucia, javier] } } });
    await db.user.deleteMany({ where: { id: { in: [lucia, javier] } } });
    await db.$disconnect();
  });

  /** A model, stored at version `first`; `edit` changes it and records the version, under the lock of the model. */
  async function model(first = 1, { recorded = true } = {}) {
    const document = salesDocument();
    const stored: Stored = { document, rows: rowsFor(document), parts: [] };
    const { id } = await db.semanticModel.create({
      data: { name: `ch1170-${randomUUID()}`, connectionId, databaseName: 'ventas', status: 'ready', modelVersion: first, model: document },
    });
    await db.semanticModelElement.createMany({ data: stored.rows.map(({ kind, key, id: rowId }) => ({ id: rowId, semanticModelId: id, kind: kind as any, key })) });
    let state = read(stored);
    let version = first;
    const documents = new Map([[first, copy(document)]]);
    const record = (before: HistoryState | null, after: HistoryState) =>
      db.$transaction(async (tx) => {
        await lockModelUnlessDeleting(tx, id);
        await insertVersion(tx, { semanticModelId: id }, {
          version, before, after, fullCopyEvery: 1000, meta: { action: before ? 'element_edited' : 'baseline', actorUserId: before ? lucia : null },
        });
        await tx.semanticModel.update({ where: { id }, data: { model: stored.document, modelVersion: version } });
      });
    if (recorded) await record(null, state);
    const edit = async () => {
      version += 1;
      stored.document.semantic_model[0].metrics[0].description = `Edit ${version}`;
      const after = read(stored, state);
      await record(state, after);
      state = after;
      documents.set(version, copy(stored.document));
      return version;
    };
    return { id, subject: { semanticModelId: id } as HistorySubject, edit, documents };
  }

  const item = (kind: HistoryItem['kind'], key: string, fragment: object, elementId: string): HistoryItem => ({
    kind, key, parentLineageId: null, elementId, side: { fragment: fragment as any, row: null },
  });

  /** An ontology with a business layer of one concept. */
  async function layer({ recorded = true } = {}) {
    const { id: semanticModelId } = await model();
    const { id } = await db.ontology.create({ data: { name: `ch1170-${randomUUID()}`, semanticModelId, status: 'ready' } });
    const root = (await db.ontologyBusinessModel.create({ data: { ontologyId: id, name: 'Ventas', version: 1 } })).id;
    const client = (await db.ontologyConcept.create({ data: { ontologyId: id, name: 'Client', type: 'entity' } })).id;
    const stateOf = (description: string): HistoryState => ({
      items: new Map([
        [root, item('root', 'root', { name: 'Ventas' }, root)],
        [client, item('concept', 'Client', { name: 'Client', description }, client)],
      ]),
      order: { concepts: [client] },
    });
    let version = 1;
    let state = stateOf('Who buys');
    const record = (before: HistoryState | null, after: HistoryState) =>
      db.$transaction(async (tx) => {
        await tx.ontologyBusinessModel.update({ where: { ontologyId: id }, data: { version } });
        await insertVersion(tx, { ontologyId: id }, {
          version, before, after, fullCopyEvery: 1000, meta: { action: before ? 'concept_edited' : 'baseline', actorUserId: before ? lucia : null },
        });
      });
    if (recorded) await record(null, state);
    const edit = async () => {
      version += 1;
      const after = stateOf(`Edit ${version}`);
      await record(state, after);
      state = after;
      return version;
    };
    return { id, subject: { ontologyId: id } as HistorySubject, edit };
  }

  const versionOf = (subject: HistorySubject, version: number) =>
    db.changeVersion.findFirstOrThrow({ where: { ...subject, version }, include: { snapshot: { select: { rawBytes: true } } } });
  const code = (promise: Promise<unknown>) => promise.then(() => null, (e) => [e.getStatus(), e.getResponse().code]);
  const audits = async (targetId: string) =>
    (await db.auditEvent.findMany({ where: { targetId, action: { contains: 'version_' } }, orderBy: { createdAt: 'asc' } })).map((a) => [a.action, a.actorUserId, a.targetType, a.meta]);

  const LAYERS = [
    ['model', model, 'semantic_model.version', 'semantic_model', 'SEMANTIC_MODEL_DELETING', (id: string) => db.semanticModel.update({ where: { id }, data: { status: 'deleting' } })],
    ['business', layer, 'ontology.business_version', 'ontology', 'ONTOLOGY_DELETING', (id: string) => db.ontology.update({ where: { id }, data: { status: 'deleting' } })],
  ] as const;

  describe.each(LAYERS)('a pin of the %s layer', (name, make, action, targetType, deletingCode, setDeleting) => {
    const at: PinLayer = name;

    it('names a version with a full copy of its own state, takes another name, and is taken away', async () => {
      const { id, subject, edit } = await make();
      await edit();
      await edit();
      const before = stateHash(await loadState(db, subject, 2));
      expect((await versionOf(subject, 2)).snapshot).toBeNull();

      expect(await pins.pin(at, id, 2, ' Before the audit ', lucia)).toEqual({
        version: 2, pin: { name: 'Before the audit', by: { id: lucia, displayName: 'Lucía Herrera' }, at: expect.any(Date) },
      });
      const pinned = await versionOf(subject, 2);
      expect(pinned).toMatchObject({ pinName: 'Before the audit', pinnedByUserId: lucia, snapshot: { rawBytes: expect.any(Number) } });
      // From its copy alone, without what came before it
      await db.changeVersion.deleteMany({ where: { ...subject, version: 1 } });
      expect(stateHash(await loadState(db, subject, 2))).toBe(before);
      await loadState(db, subject, 3);

      expect((await pins.pin(at, id, 2, 'Audit 2026', javier)).pin).toMatchObject({ name: 'Audit 2026', by: { displayName: 'Javier Castillo' } });
      await pins.unpin(at, id, 2, lucia);
      await pins.unpin(at, id, 2, lucia);
      expect(await versionOf(subject, 2)).toMatchObject({ pinName: null, pinnedAt: null, pinnedByUserId: null, snapshot: { rawBytes: expect.any(Number) } });
      const meta = { version: 2 };
      expect(await audits(id)).toEqual([
        [`${action}_pinned`, lucia, targetType, meta],
        [`${action}_pinned`, javier, targetType, meta],
        [`${action}_unpinned`, lucia, targetType, meta],
      ]);
      expect(await db.changeVersion.count({ where: { ...subject, pinnedAt: { not: null } } })).toBe(0);
    });

    it('changes nothing for a version that is not there or cannot be read back, or while the subject is deleted', async () => {
      const { id, subject, edit } = await make();
      await edit();
      expect(await code(pins.pin(at, id, 9, 'a', lucia))).toEqual([404, 'HISTORY_VERSION_NOT_FOUND']);
      expect(await code(pins.unpin(at, id, 9, lucia))).toEqual([404, 'HISTORY_VERSION_NOT_FOUND']);
      expect((await code(pins.pin(at, randomUUID(), 1, 'a', lucia)))![0]).toBe(404);

      await db.changeVersion.updateMany({ where: { ...subject, version: 2 }, data: { stateHash: 'sha256:other' } });
      expect(await code(pins.pin(at, id, 2, 'a', lucia))).toEqual([409, 'HISTORY_UNREADABLE']);
      await setDeleting(id);
      expect(await code(pins.pin(at, id, 1, 'a', lucia))).toEqual([409, deletingCode]);
      expect(await code(pins.unpin(at, id, 1, lucia))).toEqual([409, deletingCode]);
      expect(await db.changeVersion.count({ where: { ...subject, pinnedAt: { not: null } } })).toBe(0);
      expect(await audits(id)).toEqual([]);
    });

    it('waits for a write of the subject that is going on', async () => {
      const { id, subject } = await make();
      let commit!: () => void;
      let holding!: () => void;
      const held = new Promise<void>((resolve) => (holding = resolve));
      const release = new Promise<void>((resolve) => (commit = resolve));
      const write = db.$transaction(async (tx) => {
        if (name === 'model') await lockModelUnlessDeleting(tx, id);
        else await tx.ontologyBusinessModel.update({ where: { ontologyId: id }, data: { description: 'Sales of the shop' } });
        holding();
        await release;
      }, { timeout: 30_000 });
      await held;
      let done = false;
      const pin = pins.pin(at, id, 1, 'a', lucia).finally(() => (done = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(done).toBe(false);
      commit();
      await Promise.all([write, pin]);
      expect((await versionOf(subject, 1)).pinName).toBe('a');
    });

    it('records the first version of a subject without history, and pins it', async () => {
      const { id, subject } = await make(...((name === 'model' ? [1, { recorded: false }] : [{ recorded: false }]) as []));
      expect(await db.changeVersion.count({ where: subject })).toBe(0);
      await pins.pin(at, id, 1, 'Before the audit', lucia);
      expect(await versionOf(subject, 1)).toMatchObject({ action: 'baseline', actorUserId: null, pinName: 'Before the audit', snapshot: { rawBytes: expect.any(Number) } });
    });
  });

  describe('the version an ontology was built from', () => {
    const OK = { total: 1, stored: 1, failed: 0, noProvider: false, errorCode: null };

    function builder() {
      const neo = {
        fence: fakeGraphFence(),
        deleteGraph: jest.fn(async () => undefined),
        loadGraph: jest.fn(async (_id: string, _document: unknown) => ({ nodeCount: 3, relationshipCount: 1 })),
        embedGraph: jest.fn(async (): Promise<typeof OK> => OK),
      };
      const service = new OntologiesService(
        prisma, neo as any, { invalidate: jest.fn() } as any, undefined, undefined, undefined, undefined, undefined, undefined, new OntologyBuildService(prisma),
      );
      Object.assign(service, { access: openAccess(prisma) });
      const idle = async () => {
        while ((service as any).runningBuilds.size > 0) await new Promise((resolve) => setTimeout(resolve, 5));
      };
      const create = (semanticModelId: string) => service.create({ name: `ch1170-${randomUUID()}`, semanticModelId } as any, { id: lucia, roles: [] }) as Promise<any>;
      return { neo, service, idle, create };
    }
    const built = async (subject: HistorySubject) =>
      (await db.changeVersion.findMany({ where: { ...subject, builtOntology: true }, orderBy: { version: 'asc' }, include: { snapshot: { select: { rawBytes: true } } } })).map((v) => [v.version, v.snapshot !== null]);
    const stored = async (id: string) => (await db.ontology.findUniqueOrThrow({ where: { id } })).sourceModelVersion;

    it('is stored and marked by a creation and a rebuild, and an edit during a build does not move it', async () => {
      const { neo, service, create } = builder();
      const { id: modelId, subject, edit, documents } = await model(4);
      await edit();
      neo.loadGraph.mockImplementationOnce(async () => (await edit(), { nodeCount: 3, relationshipCount: 1 }));
      const { id, sourceModelVersion } = await create(modelId);
      expect(sourceModelVersion).toBe(5);
      expect(await built(subject)).toEqual([[5, true]]);
      expect((await db.semanticModel.findUniqueOrThrow({ where: { id: modelId } })).modelVersion).toBe(6);
      // The document of that version is the one the graph was built from
      const document = documentFromState(await loadState(db, subject, 5));
      expect(stableJson(document)).toBe(stableJson(neo.loadGraph.mock.calls[0][1]));
      expect(stableJson(document)).toBe(stableJson(documents.get(5)));
      expect(await service.getById(id)).toMatchObject({ sourceModelVersion: 5 });

      expect(await service.rebuild(id, lucia)).toMatchObject({ sourceModelVersion: 6 });
      expect((await service.list({ page: 1, pageSize: 100, sortBy: 'createdAt', sortOrder: 'desc' } as any, {})).items.find((o) => o.id === id)).toMatchObject({ sourceModelVersion: 6 });
      expect(await built(subject)).toEqual([[5, true], [6, true]]);
    });

    it('stays with a retry of a later step, and is read anew by a retry from the first one', async () => {
      const { neo, service, idle, create } = builder();
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { id: modelId, subject, edit } = await model();
      neo.embedGraph.mockRejectedValueOnce(new Error('no answer'));
      const { id } = await create(modelId);
      expect(await stored(id)).toBe(1);
      await edit();
      await service.retryBuild(id, lucia);
      await idle();
      expect(neo.loadGraph).toHaveBeenCalledTimes(1);
      expect(neo.embedGraph).toHaveBeenCalledTimes(2);
      expect(await stored(id)).toBe(1);
      expect(await built(subject)).toEqual([[1, true]]);

      // A graph that could not be built keeps the version of the last one; its retry reads the model again
      neo.loadGraph.mockRejectedValueOnce(new Error('no answer'));
      expect(await service.rebuild(id, lucia)).toMatchObject({ status: 'failed', sourceModelVersion: 1 });
      await edit();
      await service.retryBuild(id, lucia);
      await idle();
      expect(await stored(id)).toBe(3);
      expect(await built(subject)).toEqual([[1, true], [3, true]]);
    });

    it('is stored, marked and logged when that version cannot be read back', async () => {
      const { create } = builder();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { id: modelId, subject, edit } = await model();
      await edit();
      await db.changeVersion.updateMany({ where: { ...subject, version: 2 }, data: { stateHash: 'sha256:other' } });
      const { id, status } = await create(modelId);
      expect([status, await stored(id)]).toEqual(['ready', 2]);
      expect(await built(subject)).toEqual([[2, false]]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('(HISTORY_UNREADABLE)'));
    });

    it('is the first version of a model without history', async () => {
      const { create } = builder();
      const { id: modelId, subject } = await model(7, { recorded: false });
      const { id } = await create(modelId);
      expect(await stored(id)).toBe(7);
      expect(await versionOf(subject, 7)).toMatchObject({ action: 'baseline', builtOntology: true, snapshot: { rawBytes: expect.any(Number) } });
      expect(await db.changeVersion.count({ where: subject })).toBe(1);
    });
  });
});
