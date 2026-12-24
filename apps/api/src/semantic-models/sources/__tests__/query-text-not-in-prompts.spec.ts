/**
 * #673 (docs/research/datasets-from-a-query.md, section 21): no prompt holds
 * the query text of a query dataset. A prompt names the dataset, or says "a
 * query" over the tables it reads.
 */
import { batchColumns, buildDescribeDatasetPrompt, queryDatasetLabel } from '../../agent/prompts/describe-dataset-prompt';
import { domainDatasets } from '../../domains/domain-document';
import { profileFromFragment } from '../../drafts/dataset-draft';
import { buildDatasetFacts, buildFieldFacts, QUERY_SOURCE_LABEL } from '../../suggestions/suggestion-input';
import { buildBulkSynonymPrompt, buildElementSuggestionPrompt } from '../../suggestions/suggestion-prompt';
import { setDatasetQuery } from '../dataset-source';

const QUERY_MARKER = 'query_marker_673p';
const SQL = `SELECT c.customer_id, c.segment FROM public.customers c WHERE c.segment <> '${QUERY_MARKER}'`;
const expression = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

function queryDataset(): any {
  const d: any = {
    name: 'customer_view',
    source: 'placeholder',
    description: 'Customers with a segment.',
    primary_key: ['customer_id'],
    fields: [{ name: 'customer_id', expression: expression('customer_id') }, { name: 'segment', expression: expression('segment'), description: 'Segment code.' }],
  };
  setDatasetQuery(d, SQL, ['shop']);
  return d;
}
const doc = (d: unknown) => ({ version: '0.1.1', semantic_model: [{ name: 'shop', datasets: [d], relationships: [], metrics: [] }] });
const factOptions = { denyPatterns: [], maxSampleValues: 5 } as any;

describe('no prompt holds the query text (#673)', () => {
  it('suggestion prompts name the source as "a query"', () => {
    const dataset = queryDataset();
    const facts = buildDatasetFacts(dataset, undefined);
    expect(facts.source).toBe(QUERY_SOURCE_LABEL);
    const field = buildFieldFacts('customer_view', dataset.fields[1], undefined, factOptions);
    const prompts = [
      buildElementSuggestionPrompt({ target: 'synonyms', mode: 'grounded', count: 8, dataset: facts, neighbours: ['segment'], context: null }),
      buildElementSuggestionPrompt({ target: 'description', mode: 'creative', count: 3, dataset: facts, field, neighbours: ['customer_id'], context: null }),
      buildBulkSynonymPrompt({ mode: 'grounded', count: 5, dataset: facts, fields: [field], context: null }),
    ];
    expect(prompts[0]).toContain('Source: a query');
    expect(prompts[0]).not.toContain('Source table:');
    for (const prompt of prompts) expect(prompt).not.toContain(QUERY_MARKER);
  });

  it('a table dataset keeps its "Source table" line', () => {
    const facts = buildDatasetFacts({ name: 'orders', source: 'shop.public.orders', fields: [] }, undefined);
    expect(buildElementSuggestionPrompt({ target: 'synonyms', mode: 'grounded', count: 8, dataset: facts, neighbours: [], context: null })).toContain('Source table: shop.public.orders');
  });

  it('the dataset draft names the dataset, and its describe prompt holds no query', () => {
    const dataset = queryDataset();
    const profile = profileFromFragment(dataset, { doc: doc(dataset), evidence: { dataset: new Map(), field: new Map() } as any, evidenceName: null, facts: factOptions, maxFields: 400 });
    expect(profile.table).toBe('customer_view');
    expect(JSON.stringify(profile)).not.toContain(QUERY_MARKER);
    const prompt = buildDescribeDatasetPrompt({ profile, databaseName: 'shop', modelName: 'Shop', batch: batchColumns(profile.columns, 40)[0] });
    expect(prompt).not.toContain(QUERY_MARKER);
  });

  it('the describe prompt of a regeneration names the dataset and the tables its query reads', () => {
    const dataset = queryDataset();
    const base = profileFromFragment(dataset, { doc: doc(dataset), evidence: { dataset: new Map(), field: new Map() } as any, evidenceName: null, facts: factOptions, maxFields: 400 });
    const profile = { ...base, table: '(query).customer_view', queryDataset: 'customer_view', queryReads: ['public.customers'] };
    const prompt = buildDescribeDatasetPrompt({ profile, databaseName: 'shop', modelName: 'Shop', batch: batchColumns(profile.columns, 40)[0] });
    expect(prompt).toContain('Dataset: customer_view (a query over public.customers)');
    expect(prompt).not.toMatch(/^Table: /m);
    expect(prompt).not.toContain(QUERY_MARKER);
    expect(queryDatasetLabel([])).toBe('a query');
  });

  it('the domain suggestion reads no schema, table or query from a query dataset', () => {
    const info = domainDatasets(doc(queryDataset()));
    expect(info).toEqual([expect.objectContaining({ name: 'customer_view', schema: null, table: null })]);
    expect(JSON.stringify(info)).not.toContain(QUERY_MARKER);
  });
});
