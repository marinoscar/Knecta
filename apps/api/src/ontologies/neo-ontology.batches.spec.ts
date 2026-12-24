/** OB.3 (#693): the data graph is written and deleted in batches, and a load that fails leaves nothing. */
import { Logger } from '@nestjs/common';
import { WriteRefusedError } from '../common/utils/write-refused-error';
import { NeoOntologyService } from './neo-ontology.service';
import { fakeGraphStore } from '../../test/helpers/neo-graph-load.fake';

const ONTOLOGY_ID = 'ont-batches';

/** `tables` datasets of `fields` fields, each table but the first linked to the first. */
function model(tables: number, fields: number, description = '') {
  const expression = (sql: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: sql }] });
  return {
    semantic_model: [
      {
        name: 'm',
        datasets: Array.from({ length: tables }, (_, t) => ({
          name: `t${t}`,
          source: `db.public.t${t}`,
          description,
          fields: Array.from({ length: fields }, (_x, f) => ({ name: `f${f}`, expression: expression(`f${f}`) })),
        })),
        relationships: Array.from({ length: tables - 1 }, (_, i) => ({
          name: `r${i}`,
          from: `t${i + 1}`,
          to: 't0',
          from_columns: ['f0'],
          to_columns: ['f0'],
        })),
        metrics: [{ name: 'rows', expression: expression('COUNT(t0.f0)') }],
      },
    ],
  };
}

function setup(options: Parameters<typeof fakeGraphStore>[0] = {}) {
  const store = fakeGraphStore(options);
  const embeddings = { getProvider: jest.fn(() => { throw new Error('none'); }) };
  const service = new NeoOntologyService(store.neoGraph as any, embeddings as any, {} as any);
  return { service, store, embeddings };
}

const rowsPerTransaction = (store: ReturnType<typeof fakeGraphStore>, param: string) =>
  store.transactions.flatMap((t) => t.filter((s) => s.params?.[param]).map((s) => s.params[param].length));

describe('NeoOntologyService batches', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('writes at most 1,000 rows per transaction, in dependency order, and reports the nodes written', async () => {
    const { service, store, embeddings } = setup();
    const progress: Array<[number, number]> = [];

    const counts = await service.loadGraph(ONTOLOGY_ID, model(1200, 2), { onProgress: (d, t) => progress.push([d, t]) });

    expect(counts).toEqual({ nodeCount: 1200 + 2400 + 1 + 1, relationshipCount: 2400 + 1199 + 1 });
    expect(rowsPerTransaction(store, 'datasets')).toEqual([1000, 200]);
    expect(rowsPerTransaction(store, 'fields')).toEqual([1000, 1000, 400]);
    expect(rowsPerTransaction(store, 'relationships')).toEqual([1000, 199]);
    expect(rowsPerTransaction(store, 'metrics')).toEqual([1]);
    const data = store.transactions.slice(1); // the first holds the indexes
    expect(data.every((t) => t.length === 1)).toBe(true);
    expect(data.map((t) => Object.keys(t[0].params)[0])).toEqual([
      'datasets', 'datasets', 'fields', 'fields', 'fields', 'relationships', 'relationships', 'metrics', 'meta',
    ]);
    expect(progress.map(([done]) => done)).toEqual([1000, 1200, 2200, 3200, 3600, 3600, 3600, 3601, 3602]);
    expect(progress.every(([, total]) => total === 3602)).toBe(true);
    expect(embeddings.getProvider).not.toHaveBeenCalled();
  });

  it('writes the source of each dataset and which relationships cross, across batches, and reports progress', async () => {
    const { service, store } = setup();
    const m = model(1002, 1);
    // t0, the end of every relationship, is in `main`; t1001, in the second batch, is in `ops`
    for (const [i, d] of m.semantic_model[0].datasets.entries()) d.source = `${i === 1001 ? 'ops' : 'main'}.public.t${i}`;
    const sources = ['main', 'ops'].map((key) => ({ key, connectionId: `c-${key}`, databaseName: key, dbType: 'postgresql' }));
    const progress: number[] = [];

    await service.loadGraph(ONTOLOGY_ID, m, { sources, onProgress: (done) => progress.push(done) });

    const written = (param: string) => store.transactions.flatMap((t) => t.flatMap((s) => s.params?.[param] ?? []));
    const datasets = written('datasets');
    expect(datasets.map((d: any) => d.sourceKey)).toEqual([...Array(1001).fill('main'), 'ops']);
    const crossing = written('relationships').filter((r: any) => r.crossSource);
    expect(crossing.map((r: any) => r.fromDataset)).toEqual(['t1001']);
    expect(written('relationships').filter((r: any) => r.crossSource === false)).toHaveLength(1000);
    expect(progress.at(-1)).toBe(1002 + 1002 + 1 + 1);
  });

  it('starts a new batch when the YAML of the rows gets large', async () => {
    const { service, store } = setup();
    await service.loadGraph(ONTOLOGY_ID, model(5, 1, 'x'.repeat(900_000)));
    expect(rowsPerTransaction(store, 'datasets')).toEqual([2, 2, 1]);
  });

  it('a failed third batch: the original error is thrown and no node is left', async () => {
    const error = new Error('memory pool');
    const { service, store } = setup({ failWrite: (query, nth) => (query.includes('CREATE (fld:Field') && nth === 3 ? error : undefined) });

    await expect(service.createGraph(ONTOLOGY_ID, model(1200, 2))).rejects.toBe(error);

    expect(rowsPerTransaction(store, 'fields')).toEqual([1000, 1000]);
    expect(store.nodes).toEqual({ Dataset: 0, Field: 0, Metric: 0, OntologyMeta: 0 });
  });

  it('a cleanup that fails is logged and does not hide the original error', async () => {
    const error = new Error('memory pool');
    const { service } = setup({ failWrite: (query) => (query.includes('CREATE (fld:Field') ? error : undefined) });
    jest.spyOn(service, 'deleteGraph').mockRejectedValue(new Error('still down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.loadGraph(ONTOLOGY_ID, model(2, 1))).rejects.toBe(error);

    expect(logged).toHaveBeenCalledWith(expect.stringContaining('still down'));
  });

  describe('beforeBatch (#772)', () => {
    const refusal = new Error('not yours');
    /** Lets `allowed` batches go. */
    const gate = (allowed: number) => {
      let left = allowed;
      return jest.fn(async () => {
        if (left-- <= 0) throw refusal;
      });
    };

    it('is asked before each batch and the last node', async () => {
      const { service, store } = setup();
      const beforeBatch = jest.fn(async () => undefined);
      await service.loadGraph(ONTOLOGY_ID, model(1200, 2), { beforeBatch });
      expect(beforeBatch).toHaveBeenCalledTimes(store.transactions.length - 1); // not for the indexes
    });

    it.each([0, 1, 4])('a refusal after %i batches is thrown, and nothing is deleted', async (allowed) => {
      const { service, store } = setup();
      await expect(service.loadGraph(ONTOLOGY_ID, model(1200, 2), { beforeBatch: gate(allowed) })).rejects.toBe(refusal);
      expect(store.transactions).toHaveLength(1 + allowed);
      expect(store.deletions).toEqual([]);
    });

    it('a load that failed deletes nothing once it is refused', async () => {
      const { service, store } = setup({ failWrite: (query) => (query.includes('CREATE (fld:Field') ? new Error('down') : undefined) });
      const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      // 2 batches of datasets, the failed one of fields, then the cleanup
      await expect(service.loadGraph(ONTOLOGY_ID, model(1200, 2), { beforeBatch: gate(3) })).rejects.toBe(refusal);
      expect(store.deletions).toEqual([]);
      expect(store.nodes.Dataset).toBe(1200);
      expect(logged).not.toHaveBeenCalled();
    });

    it('the cleanup of a failed load stops at the batch that is refused', async () => {
      const { service, store } = setup({ failWrite: (query) => (query.includes('CREATE (mt:Metric') ? new Error('down') : undefined) });
      await expect(service.loadGraph(ONTOLOGY_ID, model(1200, 2), { beforeBatch: gate(8 + 1) })).rejects.toBe(refusal);
      expect(store.deletions).toEqual(['Field']);
    });
  });

  describe('inWrite (#772)', () => {
    /** Marks its place in the transaction; refuses from the `allowed`th one on. */
    const check = (allowed = Infinity, error: Error = new WriteRefusedError('not yours')) => {
      let left = allowed;
      return jest.fn(async (tx: any) => {
        await tx.run('CHECK');
        if (left-- <= 0) throw error;
      });
    };

    it('is the first statement of every write transaction, of the deletion too', async () => {
      const { service, store } = setup();
      const inWrite = check();
      await service.loadGraph(ONTOLOGY_ID, model(1200, 2), { inWrite });
      const data = store.transactions.slice(1); // the first holds the indexes
      expect(data.map((t) => t[0].query)).toEqual(data.map(() => 'CHECK'));
      expect(data.every((t) => t.length === 2)).toBe(true);
      inWrite.mockClear();
      await service.deleteGraph(ONTOLOGY_ID, { inWrite });
      expect(inWrite).toHaveBeenCalledTimes(store.deletions.length);
    });

    it('a refusal is thrown, and nothing is deleted', async () => {
      const { service, store } = setup();
      await expect(service.loadGraph(ONTOLOGY_ID, model(1200, 2), { inWrite: check(1) })).rejects.toThrow('not yours');
      expect(store.nodes.Dataset).toBe(1000);
      expect(store.deletions).toEqual([]);
    });

    it('the cleanup of a failed load stops at the transaction that is refused', async () => {
      const { service, store } = setup({ failWrite: (query) => (query.includes('CREATE (mt:Metric') ? new Error('down') : undefined) });
      await expect(service.loadGraph(ONTOLOGY_ID, model(1200, 2), { inWrite: check(8 + 1) })).rejects.toThrow('not yours');
      expect(store.deletions).toEqual(['Field']);
    });

    it('a check that could not run is a failed batch, and what was written is removed', async () => {
      const { service, store } = setup();
      const once = check(1, new Error('connection lost'));
      const inWrite = async (tx: any) => (once.mock.calls.length < 2 ? once(tx) : undefined);
      await expect(service.loadGraph(ONTOLOGY_ID, model(1200, 2), { inWrite })).rejects.toThrow('connection lost');
      expect(Object.values(store.nodes).every((n) => n === 0)).toBe(true);
    });

    it('goes with each batch of vectors, and a refused one ends the embedding', async () => {
      const refusal = new WriteRefusedError('not yours');
      const vectors = {
        updateNodeEmbeddings: jest.fn(async (..._args: any[]) => undefined),
        updateFieldEmbeddings: jest.fn(async (..._args: any[]) => { throw refusal; }),
        ensureVectorIndex: jest.fn(),
      };
      const provider = { getDimensions: () => 1, generateEmbeddings: async (texts: string[]) => texts.map(() => [1]) };
      const service = new NeoOntologyService(fakeGraphStore().neoGraph as any, { getProvider: () => provider } as any, vectors as any);
      const inWrite = check();
      await expect(service.embedGraph(ONTOLOGY_ID, model(2, 1), { inWrite })).rejects.toBe(refusal);
      expect(vectors.updateNodeEmbeddings.mock.calls[0][3]).toBe(inWrite);
      expect(vectors.updateFieldEmbeddings.mock.calls[0][2]).toBe(inWrite);
      expect(vectors.updateFieldEmbeddings).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ['nodes', { Field: 5 }, 'Field 5 instead of 4'],
    ['edges', { RELATES_TO: 2 }, 'RELATES_TO 2 instead of 1'],
  ])('fails and cleans up when Neo4j holds other %s than the model gives (a batch written twice)', async (_label, counts, text) => {
    const { service, store } = setup({ counts });
    await expect(service.loadGraph(ONTOLOGY_ID, model(2, 2))).rejects.toThrow(text);
    expect(Object.values(store.nodes).every((n) => n === 0)).toBe(true);
  });

  it('deletes label by label until nothing is left, and never a concept', async () => {
    const { service, store } = setup();
    await service.loadGraph(ONTOLOGY_ID, model(1200, 2));

    await service.deleteGraph(ONTOLOGY_ID);

    expect(store.deletions).toEqual(['Field', 'Field', 'Field', 'Metric', 'Dataset', 'Dataset', 'OntologyMeta']);
    expect(Object.values(store.nodes).every((n) => n === 0)).toBe(true);
  });
});
