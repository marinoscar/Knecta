/**
 * #674, adversarial: a graph built before #674 holds the text of a dataset's
 * query in `source` and in the YAML of the Dataset node. The readers that
 * `graph-payload.query-dataset.spec.ts` does not cover: the graph endpoint,
 * the grounding catalog and the MCP dataset schema.
 */
import * as yaml from 'js-yaml';
import { NeoOntologyService } from '../neo-ontology.service';
import { McpToolsService } from '../../mcp/mcp-tools.service';

const MARKER = 'QDS_MARKER_old';
const OLD_SOURCES = [
  `SELECT c.id FROM sales.customers_raw c WHERE c.note <> '${MARKER}'`,
  `\n  -- big ones\n  (WITH x AS (SELECT '${MARKER}' AS id) SELECT id FROM x)`,
  `/* ${MARKER} */ select id from sales.customers_raw`,
];

const record = (values: Record<string, unknown>) => ({ get: (k: string) => values[k], has: (k: string) => k in values });
const serviceOf = (records: unknown[], then: unknown[] = []) => {
  const run = jest.fn().mockResolvedValueOnce({ records }).mockResolvedValue({ records: then });
  return new NeoOntologyService({ readTransaction: async (work: any) => work({ run }) } as any, {} as any, {} as any);
};
const nodeYaml = (source: string) => yaml.dump({ name: 'big_customers', source, fields: [{ name: 'id' }] });

describe.each(OLD_SOURCES)('a Dataset node of an older graph (%#)', (source) => {
  it('the graph endpoint payload holds no query', async () => {
    const node = record({ id: '1', labels: ['Dataset'], props: { name: 'big_customers', ontologyId: 'o', source, yaml: nodeYaml(source) } });
    const graph = await serviceOf([node]).getGraph('o');
    expect(JSON.stringify(graph)).not.toContain(MARKER);
    expect(graph.nodes[0].properties).toMatchObject({ source: '', sourceKind: 'query' });
    expect(yaml.load(graph.nodes[0].properties.yaml as string)).toEqual({ name: 'big_customers', fields: [{ name: 'id' }] });
  });

  it('the grounding catalog holds no query', async () => {
    const row = record({ name: 'big_customers', label: '', source, description: '', synonyms: [], primaryKey: ['id'], embedded: false, fields: [] });
    const catalog = await serviceOf([row]).getGroundingCatalog('o');
    expect(JSON.stringify(catalog)).not.toContain(MARKER);
    expect(catalog.datasets[0]).toMatchObject({ source: '', sourceKind: 'query' });
  });

  it('MCP get_dataset_schema returns the kind and the columns, never the query', async () => {
    const row = record({ name: 'big_customers', label: '', description: 'Big ones', source, yaml: nodeYaml(source) });
    const tools: any = Object.create(McpToolsService.prototype);
    tools.neoOntologyService = serviceOf([row]);
    tools.loadReadyOntology = async () => ({ id: 'o' });
    const out = await tools.getDatasetSchema({ ontologyId: 'o', dataset: 'big_customers' });
    expect(JSON.stringify(out)).not.toContain(MARKER);
    expect(out.result.structuredContent).toMatchObject({ sourceKind: 'query', sourceTables: [], columns: [expect.objectContaining({ name: 'id' })] });
  });
});
