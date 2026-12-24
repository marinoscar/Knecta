import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { prepareOssieDocument } from '../semantic-models/agent/osi/ossie-document';
import {
  EMBEDDING_BATCH_SIZE,
  NODES_WITHOUT_EMBEDDING,
  GRAPH_RESPONSE_HIDDEN_PROPERTIES,
  NeoOntologyService,
  toGraphResponseProperties,
} from './neo-ontology.service';
import { NeoGraphService } from '../neo-graph/neo-graph.service';
import { NeoVectorService } from '../neo-graph/neo-vector.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { countRecords, type SentStatement } from '../../test/helpers/neo-graph-load.fake';

// Helper to create mock Neo4j record
const mockRecord = (data: Record<string, any>) => ({
  get: (key: string) => data[key],
});

describe('NeoOntologyService', () => {
  let service: NeoOntologyService;
  let mockNeoGraphService: any;

  beforeEach(async () => {
    mockNeoGraphService = {
      readTransaction: jest.fn(),
      writeTransaction: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NeoOntologyService,
        { provide: NeoGraphService, useValue: mockNeoGraphService },
        { provide: EmbeddingService, useValue: {} },
        { provide: NeoVectorService, useValue: {} },
      ],
    }).compile();

    service = module.get<NeoOntologyService>(NeoOntologyService);
  });

  describe('listDatasets', () => {
    it('should return correct structure when datasets exist', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                name: 'customers',
                label: 'Customer Data',
                description: 'Customer data',
                source: 'public.customers',
              }),
              mockRecord({
                name: 'orders',
                label: 'Order Records',
                description: 'Order transactions',
                source: 'public.orders',
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.listDatasets('ontology-123');

      expect(result).toEqual([
        { name: 'customers', label: 'Customer Data', description: 'Customer data', source: 'public.customers' },
        { name: 'orders', label: 'Order Records', description: 'Order transactions', source: 'public.orders' },
      ]);
      expect(mockNeoGraphService.readTransaction).toHaveBeenCalledTimes(1);
    });

    it('should return empty array when no datasets found', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [],
          }),
        };
        return work(mockTx);
      });

      const result = await service.listDatasets('ontology-empty');

      expect(result).toEqual([]);
    });

    it('should handle null description and source with defaults', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                name: 'products',
                label: null,
                description: null,
                source: null,
              }),
              mockRecord({
                name: 'inventory',
                label: undefined,
                description: undefined,
                source: undefined,
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.listDatasets('ontology-123');

      expect(result).toEqual([
        { name: 'products', label: '', description: '', source: '' },
        { name: 'inventory', label: '', description: '', source: '' },
      ]);
    });

    it('should call readTransaction with correct parameters', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({ records: [] }),
        };
        return work(mockTx);
      });

      await service.listDatasets('test-ontology-id');

      const workFunction = mockNeoGraphService.readTransaction.mock.calls[0][0];
      const mockTx = { run: jest.fn().mockResolvedValue({ records: [] }) };
      await workFunction(mockTx);

      expect(mockTx.run).toHaveBeenCalledWith(
        expect.stringContaining('MATCH (d:Dataset {ontologyId: $ontologyId})'),
        { ontologyId: 'test-ontology-id' },
      );
    });
  });

  describe('getDatasetsByNames', () => {
    it('should return matching datasets with all fields including yaml', async () => {
      const mockYaml = 'name: customers\ndescription: Customer data\n';

      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                name: 'customers',
                description: 'Customer data',
                source: 'public.customers',
                yaml: mockYaml,
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getDatasetsByNames('ontology-123', ['customers']);

      expect(result).toEqual([
        {
          name: 'customers',
          description: 'Customer data',
          source: 'public.customers',
          yaml: mockYaml,
        },
      ]);
    });

    it('should return empty array when no names match', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getDatasetsByNames('ontology-123', ['nonexistent']);

      expect(result).toEqual([]);
    });

    it('should handle subset of names matching', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                name: 'customers',
                description: 'Customer data',
                source: 'public.customers',
                yaml: 'name: customers\n',
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getDatasetsByNames('ontology-123', [
        'customers',
        'nonexistent',
      ]);

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('customers');
    });

    it('should handle null/undefined fields with defaults', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                name: 'products',
                description: null,
                source: null,
                yaml: null,
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getDatasetsByNames('ontology-123', ['products']);

      expect(result).toEqual([
        { name: 'products', description: '', source: '', yaml: '' },
      ]);
    });

    it('should call readTransaction with correct parameters', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({ records: [] }),
        };
        return work(mockTx);
      });

      const names = ['customers', 'orders'];
      await service.getDatasetsByNames('test-ontology', names);

      const workFunction = mockNeoGraphService.readTransaction.mock.calls[0][0];
      const mockTx = { run: jest.fn().mockResolvedValue({ records: [] }) };
      await workFunction(mockTx);

      expect(mockTx.run).toHaveBeenCalledWith(
        expect.stringContaining('WHERE d.name IN $names'),
        { ontologyId: 'test-ontology', names },
      );
    });
  });

  describe('getDatasetRelationships', () => {
    it('should return relationships with parsed columns', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                fromDataset: 'orders',
                toDataset: 'customers',
                name: 'order_customer',
                fromColumns: '["customer_id"]',
                toColumns: '["id"]',
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getDatasetRelationships('ontology-123', ['orders']);

      expect(result).toEqual([
        {
          fromDataset: 'orders',
          toDataset: 'customers',
          name: 'order_customer',
          fromColumns: '["customer_id"]',
          toColumns: '["id"]',
        },
      ]);
    });

    it('should return empty array when no relationships exist', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getDatasetRelationships('ontology-123', ['isolated']);

      expect(result).toEqual([]);
    });

    it('should return relationships where either from or to matches the dataset names', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                fromDataset: 'orders',
                toDataset: 'customers',
                name: 'order_customer',
                fromColumns: '["customer_id"]',
                toColumns: '["id"]',
              }),
              mockRecord({
                fromDataset: 'products',
                toDataset: 'orders',
                name: 'order_product',
                fromColumns: '["id"]',
                toColumns: '["product_id"]',
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getDatasetRelationships('ontology-123', [
        'orders',
        'customers',
      ]);

      expect(result).toHaveLength(2);
      expect(result[0].fromDataset).toBe('orders');
      expect(result[0].toDataset).toBe('customers');
      expect(result[1].fromDataset).toBe('products');
      expect(result[1].toDataset).toBe('orders');
    });

    it('should handle empty fromColumns/toColumns strings with default []', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                fromDataset: 'orders',
                toDataset: 'customers',
                name: 'order_customer',
                fromColumns: null,
                toColumns: null,
              }),
              mockRecord({
                fromDataset: 'products',
                toDataset: 'orders',
                name: 'order_product',
                fromColumns: undefined,
                toColumns: undefined,
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getDatasetRelationships('ontology-123', ['orders']);

      expect(result).toEqual([
        {
          fromDataset: 'orders',
          toDataset: 'customers',
          name: 'order_customer',
          fromColumns: '[]',
          toColumns: '[]',
        },
        {
          fromDataset: 'products',
          toDataset: 'orders',
          name: 'order_product',
          fromColumns: '[]',
          toColumns: '[]',
        },
      ]);
    });

    it('should handle empty relationship name with default', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                fromDataset: 'orders',
                toDataset: 'customers',
                name: null,
                fromColumns: '["customer_id"]',
                toColumns: '["id"]',
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getDatasetRelationships('ontology-123', ['orders']);

      expect(result[0].name).toBe('');
    });

    it('should call readTransaction with correct parameters', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({ records: [] }),
        };
        return work(mockTx);
      });

      const datasetNames = ['customers', 'orders'];
      await service.getDatasetRelationships('test-ontology', datasetNames);

      const workFunction = mockNeoGraphService.readTransaction.mock.calls[0][0];
      const mockTx = { run: jest.fn().mockResolvedValue({ records: [] }) };
      await workFunction(mockTx);

      expect(mockTx.run).toHaveBeenCalledWith(
        expect.stringContaining('WHERE from.name IN $datasetNames OR to.name IN $datasetNames'),
        { ontologyId: 'test-ontology', datasetNames },
      );
    });
  });

  describe('getAllRelationships', () => {
    it('should return all relationships for an ontology with parsed columns', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                fromDataset: 'orders',
                toDataset: 'customers',
                name: 'order_customer',
                fromColumns: '["customer_id"]',
                toColumns: '["id"]',
              }),
              mockRecord({
                fromDataset: 'orders',
                toDataset: 'products',
                name: 'order_product',
                fromColumns: '["product_id"]',
                toColumns: '["id"]',
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getAllRelationships('ontology-123');

      expect(result).toEqual([
        {
          fromDataset: 'orders',
          toDataset: 'customers',
          name: 'order_customer',
          fromColumns: ['customer_id'],
          toColumns: ['id'],
          aiContext: '',
        },
        {
          fromDataset: 'orders',
          toDataset: 'products',
          name: 'order_product',
          fromColumns: ['product_id'],
          toColumns: ['id'],
          aiContext: '',
        },
      ]);
    });

    it('should return empty array when no relationships exist', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getAllRelationships('ontology-empty');

      expect(result).toEqual([]);
    });

    it('should handle null/missing fields gracefully with defaults', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                fromDataset: 'orders',
                toDataset: 'customers',
                name: null,
                fromColumns: null,
                toColumns: null,
                aiContext: '',
              }),
              mockRecord({
                fromDataset: 'products',
                toDataset: 'categories',
                name: undefined,
                fromColumns: undefined,
                toColumns: undefined,
                aiContext: '',
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.getAllRelationships('ontology-123');

      expect(result).toEqual([
        {
          fromDataset: 'orders',
          toDataset: 'customers',
          name: '',
          fromColumns: [],
          toColumns: [],
          aiContext: '',
        },
        {
          fromDataset: 'products',
          toDataset: 'categories',
          name: '',
          fromColumns: [],
          toColumns: [],
          aiContext: '',
        },
      ]);
    });
  });

  describe('findJoinPaths', () => {
    it('should return shortest path between two datasets', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                pathNames: ['orders', 'customers'],
                rels: [
                  {
                    from: 'orders',
                    to: 'customers',
                    name: 'order_customer',
                    fromColumns: '["customer_id"]',
                    toColumns: '["id"]',
                  },
                ],
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.findJoinPaths('ontology-123', 'orders', 'customers');

      expect(result).toEqual([
        {
          datasets: ['orders', 'customers'],
          edges: [
            {
              fromDataset: 'orders',
              toDataset: 'customers',
              name: 'order_customer',
              fromColumns: ['customer_id'],
              toColumns: ['id'],
            },
          ],
        },
      ]);
    });

    it('should return empty array when no path exists', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [],
          }),
        };
        return work(mockTx);
      });

      const result = await service.findJoinPaths('ontology-123', 'isolated1', 'isolated2');

      expect(result).toEqual([]);
    });

    it('should return multiple paths if available', async () => {
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const mockTx = {
          run: jest.fn().mockResolvedValue({
            records: [
              mockRecord({
                pathNames: ['orders', 'customers'],
                rels: [
                  {
                    from: 'orders',
                    to: 'customers',
                    name: 'order_customer',
                    fromColumns: '["customer_id"]',
                    toColumns: '["id"]',
                  },
                ],
              }),
              mockRecord({
                pathNames: ['orders', 'payments', 'customers'],
                rels: [
                  {
                    from: 'orders',
                    to: 'payments',
                    name: 'order_payment',
                    fromColumns: '["id"]',
                    toColumns: '["order_id"]',
                  },
                  {
                    from: 'payments',
                    to: 'customers',
                    name: 'payment_customer',
                    fromColumns: '["customer_id"]',
                    toColumns: '["id"]',
                  },
                ],
              }),
            ],
          }),
        };
        return work(mockTx);
      });

      const result = await service.findJoinPaths('ontology-123', 'orders', 'customers');

      expect(result).toHaveLength(2);
      expect(result[0].datasets).toEqual(['orders', 'customers']);
      expect(result[1].datasets).toEqual(['orders', 'payments', 'customers']);
    });
  });

  // ==========================================================================
  // Graph version 2
  // ==========================================================================

  const v2Model = {
    semantic_model: [
      {
        name: 'Sales',
        description: 'Sales model',
        ai_context: {
          instructions: 'Revenue is always net of refunds.',
          examples: ['Total revenue last month'],
          synonyms: ['sales model'],
        },
        datasets: [
          {
            name: 'orders',
            source: 'db.public.orders',
            primary_key: ['id'],
            unique_keys: [['order_number']],
            ai_context: { synonyms: ['purchases'], instructions: 'One row per order.' },
            fields: [
              { name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } },
              { name: 'amount', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'amount' }] } },
              {
                name: 'ordered_at',
                expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'ordered_at' }] },
                dimension: { is_time: true },
                ai_context: { synonyms: ['order date'] },
              },
              { name: 'customer_id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'customer_id' }] } },
            ],
          },
          {
            name: 'customers',
            source: 'db.public.customers',
            primary_key: ['id'],
            fields: [
              { name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } },
              { name: 'region', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'region' }] } },
            ],
          },
        ],
        relationships: [
          {
            name: 'orders_to_customers',
            from: 'orders',
            to: 'customers',
            from_columns: ['customer_id'],
            to_columns: ['id'],
            ai_context: 'Every order has one customer.',
          },
        ],
        metrics: [
          {
            name: 'total_revenue',
            expression: {
              dialects: [
                { dialect: 'ANSI_SQL', expression: 'SUM(public.orders.amount)' },
                { dialect: 'SNOWFLAKE', expression: 'SUM(PUBLIC.ORDERS.AMOUNT)' },
              ],
            },
            description: 'Net revenue',
            ai_context: { synonyms: ['revenue', 'sales'] },
          },
          {
            name: 'revenue_per_region',
            expression: {
              dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(public.orders.amount) / COUNT(DISTINCT public.customers.region)' }],
            },
          },
          {
            name: 'mystery',
            expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(unknown_col)' }] },
          },
        ],
      },
    ],
  };

  describe('createGraph (version 2)', () => {
    let runs: Array<{ query: string; params: any }>;

    beforeEach(() => {
      runs = [];
      mockNeoGraphService.writeTransaction.mockImplementation(async (work: any) => {
        const tx = {
          run: jest.fn(async (query: string, params?: any) => {
            runs.push({ query, params });
            return { records: [] };
          }),
        };
        return work(tx);
      });
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => {
        const last = runs.map((r) => r.query.includes('CREATE (ds:Dataset')).lastIndexOf(true);
        return work({ run: async () => ({ records: countRecords(runs.slice(last)) }) });
      });
    });

    const findRun = (fragment: string) => runs.find((r) => r.query.includes(fragment));

    it('creates Metric nodes with USES edges and flags unresolved metrics', async () => {
      await service.createGraph('ont-1', v2Model);

      const metricRun = findRun('CREATE (mt:Metric');
      expect(metricRun).toBeDefined();
      expect(metricRun!.query).toContain('CREATE (mt)-[:USES]->(ds)');
      const metrics = metricRun!.params.metrics;
      expect(metrics.map((m: any) => m.name)).toEqual(['total_revenue', 'revenue_per_region', 'mystery']);

      const revenue = metrics[0];
      expect(revenue.datasets).toEqual(['orders']);
      expect(revenue.unresolved).toBe(false);
      expect(JSON.parse(revenue.expressions)).toEqual({
        ANSI_SQL: 'SUM(public.orders.amount)',
        SNOWFLAKE: 'SUM(PUBLIC.ORDERS.AMOUNT)',
      });
      expect(revenue.synonyms).toEqual(['revenue', 'sales']);
      expect(revenue.yaml).toContain('total_revenue');

      expect(metrics[1].datasets).toEqual(['orders', 'customers']);
      expect(metrics[2].datasets).toEqual([]);
      expect(metrics[2].unresolved).toBe(true);
    });

    it('creates the OntologyMeta node with model context and graphVersion 2', async () => {
      await service.createGraph('ont-1', v2Model);

      const metaRun = findRun('CREATE (:OntologyMeta');
      expect(metaRun).toBeDefined();
      expect(metaRun!.params).toEqual({
        ontologyId: 'ont-1',
        meta: {
          name: 'Sales',
          description: 'Sales model',
          aiContext: 'Revenue is always net of refunds.\n\nExamples:\n- Total revenue last month',
          graphVersion: 2,
        },
      });
    });

    it('stores keys, synonyms, isTime and aiContext on datasets, fields and relationships', async () => {
      await service.createGraph('ont-1', v2Model);

      const orders = findRun('CREATE (ds:Dataset')!.params.datasets[0];
      expect(orders).toMatchObject({
        name: 'orders',
        primaryKey: ['id'],
        uniqueKeys: JSON.stringify([['order_number']]),
        synonyms: ['purchases'],
        aiContext: 'One row per order.',
      });
      expect(findRun('CREATE (ds:Dataset')!.query).toContain('primaryKey: d.primaryKey');

      const fields = findRun('CREATE (fld:Field')!.params.fields;
      const orderedAt = fields.find((f: any) => f.name === 'ordered_at');
      expect(orderedAt).toMatchObject({ isTime: true, synonyms: ['order date'] });
      expect(fields.find((f: any) => f.name === 'amount').isTime).toBe(false);

      const relRun = findRun('[:RELATES_TO');
      expect(relRun!.query).toContain('aiContext: r.aiContext');
      expect(relRun!.params.relationships[0]).toMatchObject({
        fromDataset: 'orders',
        toDataset: 'customers',
        aiContext: 'Every order has one customer.',
      });
    });

    it('counts Metric and OntologyMeta nodes and USES edges', async () => {
      const result = await service.createGraph('ont-1', v2Model);
      // 2 datasets + 6 fields + 3 metrics + 1 meta
      expect(result.nodeCount).toBe(12);
      // 6 HAS_FIELD + 1 RELATES_TO + 3 USES (1 + 2 + 0)
      expect(result.relationshipCount).toBe(10);
    });

    it('creates range indexes in a separate transaction, once per process', async () => {
      await service.createGraph('ont-1', v2Model);
      await service.createGraph('ont-2', v2Model);

      const indexRuns = runs.filter((r) => r.query.startsWith('CREATE INDEX'));
      expect(indexRuns.map((r) => r.query)).toEqual(
        expect.arrayContaining([
          expect.stringContaining('FOR (n:Dataset) ON (n.ontologyId)'),
          expect.stringContaining('FOR (n:Dataset) ON (n.ontologyId, n.name)'),
          expect.stringContaining('FOR (n:Field) ON (n.ontologyId, n.name)'),
          expect.stringContaining('FOR (n:Metric) ON (n.ontologyId)'),
          expect.stringContaining('FOR (n:Metric) ON (n.ontologyId, n.name)'),
        ]),
      );
      expect(indexRuns.every((r) => r.query.includes('IF NOT EXISTS'))).toBe(true);
      // 1 index transaction + 5 batches (datasets, fields, relationships, metrics, meta) per graph
      expect(mockNeoGraphService.writeTransaction).toHaveBeenCalledTimes(11);
    });

    it('still creates the graph when index creation fails', async () => {
      mockNeoGraphService.writeTransaction
        .mockRejectedValueOnce(new Error('no schema rights'))
        .mockImplementation(async (work: any) =>
          work({
            run: jest.fn(async (query: string, params?: any) => {
              runs.push({ query, params });
              return { records: [] };
            }),
          }),
        );

      await expect(service.createGraph('ont-1', v2Model)).resolves.toEqual({
        nodeCount: 12,
        relationshipCount: 10,
      });
    });

    it('writes the same graph whether Knecta values are in ai_context or in the Knecta extension (SMQ.4)', async () => {
      const legacy = JSON.parse(JSON.stringify(v2Model));
      // The label sits after source, as in the gold model and the generator's output
      const { name, source, ...restOfOrders } = legacy.semantic_model[0].datasets[0];
      legacy.semantic_model[0].datasets[0] = { name, source, label: 'Customer Orders', ...restOfOrders };
      const orders = legacy.semantic_model[0].datasets[0];
      orders.fields[0].ai_context = { ...(orders.fields[0].ai_context ?? {}), data_type: 'integer', is_primary_key: true };
      orders.fields[1].ai_context = { ...(orders.fields[1].ai_context ?? {}), data_type: 'date', sample_data: ['2024-01-01'] };
      legacy.semantic_model[0].relationships[0].ai_context = {
        notes: 'Every order has one customer.',
        column_types: { from_columns: { customer_id: { data_type: 'integer' } } },
      };
      const { document, normalization } = prepareOssieDocument(legacy);
      expect(normalization.knectaValuesMoved.values).toBe(6);

      const graphRuns = () => runs.filter((r) => !r.query.startsWith('CREATE INDEX')).map((r) => r.params);
      await service.createGraph('ont-1', legacy);
      const before = graphRuns();
      runs = [];
      await service.createGraph('ont-1', document);
      expect(graphRuns()).toEqual(before);

      const ds = findRun('CREATE (ds:Dataset')!.params.datasets[0];
      expect(ds.label).toBe('Customer Orders');
      expect(ds.yaml).toContain('data_type: integer');
      expect(ds.yaml).not.toContain('custom_extensions');
    });

    it('loads a model without metrics (no Metric query, meta still written)', async () => {
      const model = JSON.parse(JSON.stringify(v2Model));
      delete model.semantic_model[0].metrics;
      const result = await service.createGraph('ont-1', model);
      expect(findRun('CREATE (mt:Metric')).toBeUndefined();
      expect(findRun('CREATE (:OntologyMeta')).toBeDefined();
      expect(result.nodeCount).toBe(9);
    });
  });

  describe('embeddings (DA2.6)', () => {
    let provider: { generateEmbeddings: jest.Mock; getDimensions: jest.Mock };
    let vector: { updateNodeEmbeddings: jest.Mock; updateFieldEmbeddings: jest.Mock; ensureVectorIndex: jest.Mock };
    let embedded: NeoOntologyService;

    beforeEach(() => {
      const sent: SentStatement[] = [];
      mockNeoGraphService.writeTransaction.mockImplementation(async (work: any) =>
        work({
          run: jest.fn(async (query: string, params?: any) => {
            sent.push({ query, params });
            return { records: [] };
          }),
        }),
      );
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) =>
        work({ run: async () => ({ records: countRecords(sent) }) }),
      );
      provider = {
        generateEmbeddings: jest.fn(async (texts: string[]) => texts.map((_, i) => [i, 0.5])),
        getDimensions: jest.fn().mockReturnValue(2),
      };
      vector = {
        updateNodeEmbeddings: jest.fn().mockResolvedValue(undefined),
        updateFieldEmbeddings: jest.fn().mockResolvedValue(undefined),
        ensureVectorIndex: jest.fn().mockResolvedValue(undefined),
      };
      embedded = new NeoOntologyService(
        mockNeoGraphService,
        { getProvider: () => provider } as any,
        vector as any,
      );
    });

    const allTexts = () => provider.generateEmbeddings.mock.calls.flatMap((c: any[]) => c[0] as string[]);

    it('writes Dataset, Field and Metric embeddings on create, from short texts (not the YAML)', async () => {
      await embedded.createGraph('ont-1', v2Model);

      const texts = allTexts();
      expect(texts).toContain('orders. Synonyms: purchases.');
      expect(texts).toContain('orders . ordered_at. Synonyms: order date.');
      expect(texts).toContain('customers . region.');
      expect(texts).toContain('total_revenue: Net revenue. Synonyms: revenue, sales.');
      expect(texts.some((t) => t.includes('expression:'))).toBe(false);

      expect(vector.updateNodeEmbeddings).toHaveBeenCalledWith('ont-1', 'Dataset', [
        { name: 'orders', embedding: expect.any(Array) },
        { name: 'customers', embedding: expect.any(Array) },
      ], undefined);
      const fieldUpdates = vector.updateFieldEmbeddings.mock.calls.flatMap((c: any[]) => c[1]);
      expect(fieldUpdates.map((f: any) => `${f.datasetName}.${f.name}`)).toEqual([
        'orders.id',
        'orders.amount',
        'orders.ordered_at',
        'orders.customer_id',
        'customers.id',
        'customers.region',
      ]);
      expect(vector.updateNodeEmbeddings).toHaveBeenCalledWith(
        'ont-1',
        'Metric',
        expect.arrayContaining([{ name: 'total_revenue', embedding: expect.any(Array) }]),
        undefined,
      );
    });

    it('batches embedding requests', async () => {
      const wide = JSON.parse(JSON.stringify(v2Model));
      wide.semantic_model[0].datasets[1].fields = Array.from({ length: EMBEDDING_BATCH_SIZE + 10 }, (_, i) => ({
        name: `c${i}`,
        expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `c${i}` }] },
      }));
      await embedded.createGraph('ont-1', wide);

      for (const call of provider.generateEmbeddings.mock.calls) {
        expect(call[0].length).toBeLessThanOrEqual(EMBEDDING_BATCH_SIZE);
      }
      const calls = [...vector.updateNodeEmbeddings.mock.calls.map((c) => c[2]), ...vector.updateFieldEmbeddings.mock.calls.map((c) => c[1])];
      expect(calls.every((rows) => rows.length <= EMBEDDING_BATCH_SIZE)).toBe(true);
      const fieldCount = vector.updateFieldEmbeddings.mock.calls.reduce((n: number, c: any[]) => n + c[1].length, 0);
      expect(fieldCount).toBe(4 + EMBEDDING_BATCH_SIZE + 10);
    });

    it('does not fail graph creation when embedding fails', async () => {
      provider.generateEmbeddings.mockRejectedValue(new Error('rate limited'));
      await expect(embedded.createGraph('ont-1', v2Model)).resolves.toEqual({ nodeCount: 12, relationshipCount: 10 });
      expect(vector.updateFieldEmbeddings).not.toHaveBeenCalled();
    });

    describe('embedGraph returns its outcome (OB.4)', () => {
      const secret = 'Salario de Valentina Ortiz';

      it('counts the texts stored, from 0 to all', async () => {
        const onProgress = jest.fn();
        const outcome = await embedded.embedGraph('ont-1', v2Model, { onProgress });
        const texts = allTexts().length;
        expect(outcome).toEqual({ total: texts, stored: texts, failed: 0, noProvider: false, errorCode: null });
        const done = onProgress.mock.calls.map((c) => c[0]);
        expect([done[0], done.at(-1)]).toEqual([0, texts]);
        expect(done).toEqual([...done].sort((a, b) => a - b));
        // Without a listener the count is the same.
        await expect(embedded.embedGraph('ont-1', v2Model)).resolves.toMatchObject({ stored: texts, failed: 0 });
      });

      /** `v2Model` with a second dataset of `n` fields. */
      const wideModel = (n: number) => {
        const wide = JSON.parse(JSON.stringify(v2Model));
        wide.semantic_model[0].datasets[1].fields = Array.from({ length: n }, (_, i) => ({
          name: `c${i}`,
          expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `c${i}` }] },
        }));
        return wide;
      };

      it('a batch that fails costs that batch only, and its message is not logged', async () => {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        const answer = provider.generateEmbeddings.getMockImplementation()!;
        let call = 0;
        provider.generateEmbeddings.mockImplementation(async (texts: string[]) => {
          if (++call === 2) throw new Error(secret);
          return answer(texts);
        });
        const outcome = await embedded.embedGraph('ont-1', wideModel(4 * EMBEDDING_BATCH_SIZE));
        expect(outcome).toEqual({
          total: outcome.total,
          stored: outcome.total - EMBEDDING_BATCH_SIZE,
          failed: EMBEDDING_BATCH_SIZE,
          noProvider: false,
          errorCode: 'embedding_failed',
        });
        const written = [...vector.updateNodeEmbeddings.mock.calls.map((c) => c[2]), ...vector.updateFieldEmbeddings.mock.calls.map((c) => c[1])];
        expect(written.flat()).toHaveLength(outcome.stored);
        // The metrics are in the last batch, after the one that failed.
        expect(vector.updateNodeEmbeddings.mock.calls.map((c) => c[1])).toContain('Metric');
        expect(JSON.stringify(warn.mock.calls)).toContain('1 batches failed');
        expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
        warn.mockRestore();
      });

      it('fewer vectors than texts is a failure, not a node without a vector', async () => {
        provider.generateEmbeddings.mockResolvedValue([[1]]);
        await expect(embedded.embedGraph('ont-1', v2Model)).resolves.toMatchObject({ stored: 0, errorCode: 'embedding_failed' });
      });

      describe('onlyMissing (#696)', () => {
        const missing = (rows: Array<[string, string | null, string]>) =>
          mockNeoGraphService.readTransaction.mockImplementation(async (work: any) =>
            work({
              run: async (query: string, params: any) => {
                expect(query).toBe(NODES_WITHOUT_EMBEDDING);
                expect(params).toEqual({ ontologyId: 'ont-1' });
                return { records: rows.map(([kind, datasetName, name]) => mockRecord({ kind, datasetName, name })) };
              },
            }),
          );

        it('embeds only the nodes without a vector, told apart by dataset, with the same texts', async () => {
          missing([
            ['Dataset', null, 'customers'],
            ['Field', 'customers', 'id'], // `orders.id` has its vector
            ['Metric', null, 'total_revenue'],
          ]);
          const onProgress = jest.fn();
          const outcome = await embedded.embedGraph('ont-1', v2Model, { onlyMissing: true, onProgress });
          expect(outcome).toEqual({ total: 3, stored: 3, failed: 0, noProvider: false, errorCode: null });
          expect(onProgress.mock.calls).toEqual([[0, 3], [3, 3]]);
          expect(vector.updateNodeEmbeddings.mock.calls.map((c) => [c[1], c[2].map((r: any) => r.name)])).toEqual([
            ['Dataset', ['customers']],
            ['Metric', ['total_revenue']],
          ]);
          expect(vector.updateFieldEmbeddings).toHaveBeenCalledWith('ont-1', [
            { datasetName: 'customers', name: 'id', embedding: expect.any(Array) },
          ], undefined);
          const some = allTexts();
          provider.generateEmbeddings.mockClear();
          await embedded.embedGraph('ont-1', v2Model);
          expect(allTexts()).toEqual(expect.arrayContaining(some));
        });

        it('calls no provider when every node has a vector', async () => {
          missing([]);
          await expect(embedded.embedGraph('ont-1', v2Model, { onlyMissing: true })).resolves.toEqual({
            total: 0, stored: 0, failed: 0, noProvider: false, errorCode: null,
          });
          expect(provider.generateEmbeddings).not.toHaveBeenCalled();
        });

        it('throws when the missing nodes cannot be read', async () => {
          mockNeoGraphService.readTransaction.mockRejectedValue(new Error('neo4j down'));
          await expect(embedded.embedGraph('ont-1', v2Model, { onlyMissing: true })).rejects.toThrow('neo4j down');
        });
      });

      it('says that no provider is configured', async () => {
        const none = new NeoOntologyService(mockNeoGraphService, { getProvider: () => { throw new Error('no key'); } } as any, vector as any);
        await expect(none.embedGraph('ont-1', v2Model)).resolves.toMatchObject({ stored: 0, failed: 0, noProvider: true, errorCode: null });
      });
    });

    it('backfills all three node types from the stored graph', async () => {
      mockNeoGraphService.readTransaction
        .mockImplementationOnce(async (work: any) =>
          work({
            run: jest.fn().mockResolvedValue({
              records: [
                mockRecord({ id: '1', labels: ['Dataset'], props: { name: 'orders', label: 'Orders', description: 'All orders', synonyms: ['sales'] } }),
                mockRecord({ id: '2', labels: ['Field'], props: { name: 'amount', datasetName: 'orders', label: '', description: 'Order total' } }),
                mockRecord({ id: '3', labels: ['Metric'], props: { name: 'revenue', description: 'Sum of amount', synonyms: [] } }),
              ],
            }),
          }),
        )
        .mockImplementationOnce(async (work: any) => work({ run: jest.fn().mockResolvedValue({ records: [] }) }));

      await embedded.backfillEmbeddings('ont-1');

      expect(allTexts()).toEqual([
        'orders: All orders. Synonyms: sales.',
        'Orders . amount: Order total.',
        'revenue: Sum of amount.',
      ]);
      expect(vector.updateFieldEmbeddings).toHaveBeenCalledWith('ont-1', [
        { datasetName: 'orders', name: 'amount', embedding: expect.any(Array) },
      ], undefined);
    });
  });

  describe('getGroundingCatalog', () => {
    it('returns datasets with fields, keys, synonyms and embedding counts', async () => {
      let query = '';
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) =>
        work({
          run: jest.fn(async (q: string) => {
            query = q;
            return {
              records: [
                mockRecord({
                  name: 'orders',
                  label: 'Orders',
                  source: 'public.orders',
                  description: 'All orders',
                  synonyms: ['purchases'],
                  primaryKey: ['id'],
                  embedded: true,
                  fields: [
                    { name: 'id', label: '', synonyms: null, isTime: false, embedded: true },
                    { name: 'ordered_at', label: 'Order date', synonyms: ['date'], isTime: true, embedded: false },
                  ],
                }),
                mockRecord({ name: 'empty', label: null, source: null, description: null, synonyms: null, primaryKey: null, embedded: false, fields: [null] }),
              ],
            };
          }),
        }),
      );

      const catalog = await service.getGroundingCatalog('ont-1');

      expect(query).toContain('MATCH (d:Dataset {ontologyId: $ontologyId})');
      expect(query).not.toContain('yaml');
      expect(catalog.fieldCount).toBe(2);
      expect(catalog.embeddedFieldCount).toBe(1);
      expect(catalog.datasets[0]).toEqual({
        name: 'orders',
        label: 'Orders',
        source: 'public.orders',
        description: 'All orders',
        synonyms: ['purchases'],
        primaryKey: ['id'],
        embedded: true,
        fields: [
          { name: 'id', label: '', synonyms: [], isTime: false },
          { name: 'ordered_at', label: 'Order date', synonyms: ['date'], isTime: true },
        ],
      });
      expect(catalog.datasets[1]).toMatchObject({ name: 'empty', label: '', synonyms: [], primaryKey: [], fields: [] });
    });
  });

  describe('getGraph', () => {
    it('labels Metric nodes and excludes OntologyMeta', async () => {
      const run = jest
        .fn()
        .mockResolvedValueOnce({
          records: [
            mockRecord({ id: 'n1', labels: ['Dataset'], props: { name: 'orders' } }),
            mockRecord({ id: 'n2', labels: ['Field'], props: { name: 'amount' } }),
            mockRecord({ id: 'n3', labels: ['Metric'], props: { name: 'total_revenue' } }),
          ],
        })
        .mockResolvedValueOnce({
          records: [mockRecord({ sourceId: 'n3', targetId: 'n1', type: 'USES', props: {}, id: 'e1' })],
        });
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => work({ run }));

      const graph = await service.getGraph('ont-1');

      expect(run.mock.calls[0][0]).toContain('WHERE NOT n:OntologyMeta');
      expect(run.mock.calls[0][0]).toContain('NOT n:OntologyBuildFence');
      // The business projection (BO.6) is not part of the physical graph.
      expect(run.mock.calls[0][0]).toContain('NOT n:Concept AND NOT n:ConceptRelationship');
      expect(run.mock.calls[1][0]).toContain('WHERE NOT a:Concept AND NOT a:ConceptRelationship');
      expect(graph.nodes.map((n) => n.label)).toEqual(['Dataset', 'Field', 'Metric']);
      expect(graph.edges[0]).toMatchObject({ source: 'n3', target: 'n1', type: 'USES' });
    });

    it('never returns an embedding on a node or an edge (BO.2)', async () => {
      const vector = Array.from({ length: 1536 }, (_, i) => i / 1536);
      const run = jest
        .fn()
        .mockResolvedValueOnce({
          records: [
            mockRecord({
              id: 'n1',
              labels: ['Dataset'],
              props: { name: 'orders', description: 'Orders', yaml: 'name: orders', embedding: vector },
            }),
            mockRecord({ id: 'n2', labels: ['Field'], props: { name: 'amount', embedding: vector } }),
            mockRecord({ id: 'n3', labels: ['Metric'], props: { name: 'revenue', embedding: vector } }),
          ],
        })
        .mockResolvedValueOnce({
          records: [
            mockRecord({
              sourceId: 'n1',
              targetId: 'n2',
              type: 'HAS_FIELD',
              props: { embedding: vector, note: 'kept' },
              id: 'e1',
            }),
          ],
        });
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => work({ run }));

      const graph = await service.getGraph('ont-1');

      expect(GRAPH_RESPONSE_HIDDEN_PROPERTIES).toEqual(['embedding']);
      for (const node of graph.nodes) {
        expect(node.properties).not.toHaveProperty('embedding');
      }
      expect(graph.edges[0].properties).toEqual({ note: 'kept' });
      // Other properties are untouched
      expect(graph.nodes[0].properties).toEqual({
        name: 'orders',
        description: 'Orders',
        yaml: 'name: orders',
      });
      // The Cypher still reads the whole property map; filtering is in code
      expect(run.mock.calls[0][0]).toContain('properties(n)');
    });
  });

  describe('toGraphResponseProperties', () => {
    it('drops hidden properties and copies the rest', () => {
      expect(toGraphResponseProperties({ name: 'x', embedding: [1, 2, 3], synonyms: ['a'] })).toEqual({
        name: 'x',
        synonyms: ['a'],
      });
    });

    it('returns an empty object for null or undefined', () => {
      expect(toGraphResponseProperties(null)).toEqual({});
      expect(toGraphResponseProperties(undefined)).toEqual({});
    });
  });

  describe('listMetrics / getMetricsByNames', () => {
    const metricRecords = [
      mockRecord({
        name: 'mystery',
        description: null,
        expressions: '{"ANSI_SQL":"SUM(x)"}',
        synonyms: null,
        aiContext: null,
        unresolved: true,
        datasets: [],
      }),
      mockRecord({
        name: 'total_revenue',
        description: 'Net revenue',
        expressions: '{"ANSI_SQL":"SUM(public.orders.amount)"}',
        synonyms: ['revenue'],
        aiContext: 'Net of refunds',
        unresolved: false,
        datasets: ['orders'],
      }),
    ];

    it('returns parsed metrics with their datasets', async () => {
      const run = jest.fn().mockResolvedValue({ records: metricRecords });
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => work({ run }));

      const metrics = await service.listMetrics('ont-1');

      expect(run.mock.calls[0][0]).toContain('MATCH (m:Metric {ontologyId: $ontologyId})');
      expect(run.mock.calls[0][0]).toContain('[:USES]->');
      expect(run.mock.calls[0][1]).toEqual({ ontologyId: 'ont-1' });
      expect(metrics).toEqual([
        { name: 'mystery', description: '', expressions: { ANSI_SQL: 'SUM(x)' }, synonyms: [], aiContext: '', datasets: [], unresolved: true },
        {
          name: 'total_revenue',
          description: 'Net revenue',
          expressions: { ANSI_SQL: 'SUM(public.orders.amount)' },
          synonyms: ['revenue'],
          aiContext: 'Net of refunds',
          datasets: ['orders'],
          unresolved: false,
        },
      ]);
    });

    it('filters by name', async () => {
      const run = jest.fn().mockResolvedValue({ records: [metricRecords[1]] });
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => work({ run }));

      const metrics = await service.getMetricsByNames('ont-1', ['total_revenue']);

      expect(run.mock.calls[0][0]).toContain('WHERE m.name IN $names');
      expect(run.mock.calls[0][1]).toEqual({ ontologyId: 'ont-1', names: ['total_revenue'] });
      expect(metrics).toHaveLength(1);
    });

    it('returns [] for no names without querying', async () => {
      await expect(service.getMetricsByNames('ont-1', [])).resolves.toEqual([]);
      expect(mockNeoGraphService.readTransaction).not.toHaveBeenCalled();
    });
  });

  describe('getModelContext', () => {
    it('returns the OntologyMeta properties', async () => {
      const run = jest.fn().mockResolvedValue({
        records: [mockRecord({ name: 'Sales', description: 'd', aiContext: 'ctx', graphVersion: 2 })],
      });
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => work({ run }));

      await expect(service.getModelContext('ont-1')).resolves.toEqual({
        name: 'Sales',
        description: 'd',
        aiContext: 'ctx',
        graphVersion: 2,
      });
    });

    it('converts Neo4j integers', async () => {
      const run = jest.fn().mockResolvedValue({
        records: [mockRecord({ name: 'Sales', description: '', aiContext: '', graphVersion: { toNumber: () => 2 } })],
      });
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => work({ run }));

      expect((await service.getModelContext('ont-1'))!.graphVersion).toBe(2);
    });

    it('returns null for a version 1 graph', async () => {
      const run = jest.fn().mockResolvedValue({ records: [] });
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => work({ run }));

      await expect(service.getModelContext('ont-1')).resolves.toBeNull();
    });
  });

  describe('getAllRelationships aiContext', () => {
    it('returns the relationship aiContext', async () => {
      const run = jest.fn().mockResolvedValue({
        records: [
          mockRecord({
            fromDataset: 'orders',
            toDataset: 'customers',
            name: 'r',
            fromColumns: '["customer_id"]',
            toColumns: '["id"]',
            aiContext: 'Every order has one customer.',
          }),
        ],
      });
      mockNeoGraphService.readTransaction.mockImplementation(async (work: any) => work({ run }));

      const [rel] = await service.getAllRelationships('ont-1');
      expect(run.mock.calls[0][0]).toContain('r.aiContext AS aiContext');
      expect(rel.aiContext).toBe('Every order has one customer.');
    });
  });
});
