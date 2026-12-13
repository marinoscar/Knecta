import { NeoVectorService } from './neo-vector.service';

const record = (data: Record<string, unknown>) => ({ get: (k: string) => data[k] });

describe('NeoVectorService', () => {
  let neoGraph: { readTransaction: jest.Mock; writeTransaction: jest.Mock };
  let service: NeoVectorService;
  let runs: Array<{ query: string; params: any }>;

  beforeEach(() => {
    runs = [];
    const tx = (records: unknown[]) => ({
      run: jest.fn(async (query: string, params: any) => {
        runs.push({ query, params });
        return { records };
      }),
    });
    neoGraph = {
      readTransaction: jest.fn(async (work: any) =>
        work(
          tx([
            record({ name: 'amount', datasetName: 'orders', score: 0.91 }),
            record({ name: 'region', datasetName: null, score: 0.5 }),
          ]),
        ),
      ),
      writeTransaction: jest.fn(async (work: any) => work(tx([]))),
    };
    service = new NeoVectorService(neoGraph as any);
  });

  describe('searchScoped', () => {
    it('scores nodes of one label and one ontology with vector.similarity.cosine, without an index', async () => {
      const hits = await service.searchScoped('ont-a', 'Field', [0.1, 0.2], 25);

      expect(hits).toEqual([
        { name: 'amount', datasetName: 'orders', score: 0.91 },
        { name: 'region', datasetName: null, score: 0.5 },
      ]);
      const { query, params } = runs[0];
      expect(query).toContain('MATCH (n:Field {ontologyId: $ontologyId})');
      expect(query).toContain('vector.similarity.cosine(n.embedding, $queryEmbedding)');
      expect(query).toContain('size(n.embedding) = size($queryEmbedding)');
      expect(query).toContain('ORDER BY score DESC');
      expect(query).not.toContain('db.index.vector.queryNodes');
      expect(params.ontologyId).toBe('ont-a');
      expect(params.queryEmbedding).toEqual([0.1, 0.2]);
      expect(params.topK.toNumber()).toBe(25);
    });

    it('accepts only Dataset, Field and Metric labels', async () => {
      await expect(service.searchScoped('o', 'Dataset) DETACH DELETE (n' as any, [1], 5)).rejects.toThrow('Invalid label');
      await expect(service.searchScoped('o', 'User' as any, [1], 5)).rejects.toThrow('Invalid label');
      expect(neoGraph.readTransaction).not.toHaveBeenCalled();
    });

    it('rejects a bad topK and returns nothing for an empty embedding', async () => {
      await expect(service.searchScoped('o', 'Metric', [1], 0)).rejects.toThrow('Invalid topK');
      await expect(service.searchScoped('o', 'Metric', [1], 2.5)).rejects.toThrow('Invalid topK');
      expect(await service.searchScoped('o', 'Metric', [], 5)).toEqual([]);
      expect(neoGraph.readTransaction).not.toHaveBeenCalled();
    });
  });

  describe('updateFieldEmbeddings', () => {
    it('matches fields by ontology, dataset and name', async () => {
      await service.updateFieldEmbeddings('ont-a', [{ datasetName: 'orders', name: 'id', embedding: [1, 2] }]);
      expect(runs[0].query).toContain('MATCH (n:Field {ontologyId: $ontologyId, datasetName: e.datasetName, name: e.name})');
      expect(runs[0].params).toEqual({ ontologyId: 'ont-a', embeddings: [{ datasetName: 'orders', name: 'id', embedding: [1, 2] }] });
    });

    it('does nothing for an empty list', async () => {
      await service.updateFieldEmbeddings('ont-a', []);
      expect(neoGraph.writeTransaction).not.toHaveBeenCalled();
    });
  });
});
