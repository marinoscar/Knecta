/**
 * #1430: a file that waits to be saved belongs to `stagedModelId`, gets its
 * model and its position in one statement, and the limit of 50 files holds
 * where files join. In-memory Prisma; the locks are covered on PostgreSQL.
 */
import { HttpException, Logger } from '@nestjs/common';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { shopModel } from '../../elements/__tests__/fixtures';
import { MAX_CONTEXT_FILES } from '../context-file-facts';
import { GenerationContextService } from '../generation-context.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740aa';
const LUCIA = '11111111-1111-4111-8111-111111111111';
const MATEO = '22222222-2222-4222-8222-222222222222';
const READ = {
  fileName: 'guia.md', mime: 'text/markdown', bytes: 12, sha256: 'a'.repeat(64), readStatus: 'read' as const, readCode: null,
  pages: null, pagesWithoutText: null, chars: 12, pageStarts: null,
};
const READING = [{ staged: false, status: 'running' }];

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (e: unknown) => (e instanceof HttpException ? (e.getResponse() as { code?: string }).code : Promise.reject(e)),
  );

function setup(files = 0) {
  const store: any = createFakePrisma();
  store.user = { findMany: jest.fn().mockResolvedValue([]) };
  store.semanticModel.rows.push({ id: MODEL_ID, name: 'shop', connectionId: 'conn', databaseName: 'db', model: shopModel(), modelVersion: 1 });
  store.sources.push({ id: 's', semanticModelId: MODEL_ID, key: 'shop', connectionId: 'conn', databaseName: 'db', position: 0, connection: { name: 'Shop', dbType: 'postgresql' } });
  for (let position = 0; position < files; position++) {
    store.contextParts.push({ ...READ, id: `f${position}`, semanticModelId: MODEL_ID, stagedModelId: null, stagedAt: null, position, kind: 'file', isSql: false, title: `f${position}.md`, text: 'texto', addedById: LUCIA, addedAt: new Date() });
  }
  const upload = (id: string, values: object = {}) =>
    store.contextParts.push({
      ...READ, id, semanticModelId: null, stagedModelId: MODEL_ID, stagedAt: new Date(), position: 0, kind: 'file', isSql: false, title: `${id}.md`, text: 'subido',
      addedById: LUCIA, addedAt: new Date(), fileJobs: [], ...values,
    });
  const service = new GenerationContextService(store);
  const savedIds = () => store.contextParts.filter((p: any) => p.semanticModelId === MODEL_ID).sort((a: any, b: any) => a.position - b.position).map((p: any) => p.id);
  const add = (id: string) => service.addReadFile(MODEL_ID, id, { text: 'leído', file: READ }, LUCIA, async () => undefined);
  const put = (ids: string[], userId = LUCIA) => service.put(MODEL_ID, { parts: ids.map((id) => ({ id })) as never }, version(), userId);
  const version = () => store.models[0].modelVersion;
  const row = (id: string) => store.contextParts.find((p: any) => p.id === id);
  return { store, service, upload, savedIds, add, put, version, row };
}

describe('uploads to the context of a model (#1430)', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('saving a waiting file gives it its model and its position in one statement', async () => {
    const { store, upload, put, row, savedIds } = setup(1);
    upload('nuevo', { isSql: true });
    const updates = jest.spyOn(store.semanticModelContextPart, 'updateMany');

    const saved = await put(['nuevo', 'f0']);

    expect(savedIds()).toEqual(['nuevo', 'f0']);
    expect(row('nuevo')).toMatchObject({ semanticModelId: MODEL_ID, stagedModelId: null, stagedAt: null, position: 0, kind: 'file', isSql: true });
    expect(saved.parts.map((p) => p.kind)).toEqual(['sql', 'file']);
    const ofUpload = updates.mock.calls.map(([args]: any) => args).filter((a) => a.where.id === 'nuevo' && 'position' in a.data);
    expect(ofUpload).toEqual([{ where: { id: 'nuevo', stagedModelId: MODEL_ID }, data: expect.objectContaining({ semanticModelId: MODEL_ID, stagedModelId: null, stagedAt: null, position: 0 }) }]);
  });

  it('a waiting file is in no context, and only its person can save it', async () => {
    const { service, upload, put } = setup(1);
    upload('de-lucia');

    expect((await service.get(MODEL_ID)).parts.map((p) => p.id)).toEqual(['f0']);
    expect(await refusal(put(['f0', 'de-lucia'], MATEO))).toBe('CONTEXT_FILE_NOT_FOUND');
  });

  describe('at most 50 files', () => {
    it('a list with an uploaded file leaves the place of a file that joins by itself, not of one that waits for its person', async () => {
      const { upload, put, savedIds } = setup(MAX_CONTEXT_FILES - 2);
      const now = savedIds();
      upload('mio');
      upload('de-mateo', { addedById: MATEO });
      upload('en-camino', { addedById: MATEO, fileJobs: READING });

      await put([...now, 'mio']);
      expect(savedIds()).toHaveLength(MAX_CONTEXT_FILES - 1);
      upload('otro');
      expect(await refusal(put([...savedIds(), 'otro']))).toBe('CONTEXT_FILE_LIMIT');
    });

    it('counts again under the lock what came in after the first count', async () => {
      const { store, upload, put, savedIds, version } = setup(MAX_CONTEXT_FILES - 1);
      upload('mio');
      const count = store.semanticModelContextPart.count;
      jest.spyOn(store.semanticModelContextPart, 'count').mockImplementation(async (args: any) => {
        upload('en-camino', { addedById: MATEO, fileJobs: READING });
        return count(args);
      });

      expect(await refusal(put([...savedIds(), 'mio']))).toBe('CONTEXT_FILE_LIMIT');
      expect(version()).toBe(1);
    });

    it('a list that brings no file is saved, also over the limit', async () => {
      const { upload, put, savedIds } = setup(MAX_CONTEXT_FILES);
      upload('en-camino', { fileJobs: READING });

      await put(savedIds().reverse());

      expect(savedIds()[0]).toBe(`f${MAX_CONTEXT_FILES - 1}`);
    });

    it('of two files that were read for the last place one joins; the other keeps its text and waits', async () => {
      const { upload, add, row, savedIds, version } = setup(MAX_CONTEXT_FILES - 1);
      upload('uno', { readStatus: null, text: '' });
      upload('dos', { readStatus: null, text: '' });

      expect(await add('uno')).toBe('added');
      expect(version()).toBe(2);
      expect(await add('dos')).toBe('no_room');

      expect(savedIds()).toHaveLength(MAX_CONTEXT_FILES);
      expect(version()).toBe(2);
      expect(row('dos')).toMatchObject({ semanticModelId: null, stagedModelId: MODEL_ID, text: 'leído', readStatus: 'read' });
      expect(await add('quitado')).toBe('removed');
    });
  });
});
