/**
 * OD.16 (#584): the join edges of the graph carry source columns, which SQL
 * needs, and a model whose fields are named like their columns gives the same
 * graph as before.
 */
import { NeoOntologyService } from './neo-ontology.service';
import { countRecords } from '../../test/helpers/neo-graph-load.fake';

const field = (name: string, expression = name) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });

function model(regionCode = 'region_code', customerRef = 'region_code') {
  return {
    semantic_model: [
      {
        name: 'm',
        datasets: [
          {
            name: 'regions',
            source: 'db.public.regions',
            primary_key: ['region_code'],
            fields: [field('region_code', regionCode), field('country', 'country')],
          },
          {
            name: 'customers',
            source: 'db.public.customers',
            fields: [field('region_code', customerRef), field('country', 'country')],
          },
        ],
        relationships: [
          {
            name: 'customers_to_regions',
            from: 'customers',
            to: 'regions',
            from_columns: ['region_code', 'country'],
            to_columns: ['region_code', 'country'],
          },
        ],
        metrics: [],
      },
    ],
  };
}

/** Every write `createGraph` sends to Neo4j. */
async function writesOf(document: unknown) {
  const writes: Array<{ query: string; params: any }> = [];
  const graph = {
    writeTransaction: jest.fn(async (work: any) =>
      work({
        run: jest.fn(async (query: string, params?: any) => {
          writes.push({ query, params });
          return { records: [] };
        }),
      }),
    ),
    readTransaction: jest.fn(async (work: any) => work({ run: async () => ({ records: countRecords(writes) }) })),
  };
  const embeddings = {
    getProvider: () => {
      throw new Error('none');
    },
  };
  await new NeoOntologyService(graph as any, {} as any, embeddings as any).createGraph('o1', document as any);
  return writes;
}

const edges = (writes: Array<{ query: string; params: any }>) => writes.find((w) => w.params?.relationships)!.params.relationships;

describe('NeoOntologyService.createGraph: join columns (OD.16)', () => {
  it('writes the field names unchanged when they are the column names (same payload as before)', async () => {
    const [edge] = edges(await writesOf(model()));

    expect(edge.fromColumns).toBe(JSON.stringify(['region_code', 'country']));
    expect(edge.toColumns).toBe(JSON.stringify(['region_code', 'country']));
  });

  it('writes the source column of each side once a field reads a column of another name', async () => {
    const [edge] = edges(await writesOf(model('sales_region', '"Region Ref"')));

    expect(edge.fromColumns).toBe(JSON.stringify(['Region Ref', 'country']));
    expect(edge.toColumns).toBe(JSON.stringify(['sales_region', 'country']));
  });

  it('keeps the field names everywhere else: the edge YAML, the field nodes and the primary key', async () => {
    const writes = await writesOf(model('sales_region'));
    const [edge] = edges(writes);
    const fields = writes.find((w) => w.params?.fields)!.params.fields;
    const datasets = writes.find((w) => w.params?.datasets)!.params.datasets;

    expect(edge.yaml).toContain('to_columns:\n  - region_code');
    expect(fields.map((f: any) => `${f.datasetName}.${f.name}=${f.expression}`)).toContain('regions.region_code=sales_region');
    expect(datasets.find((d: any) => d.name === 'regions').primaryKey).toEqual(['region_code']);
  });
});
