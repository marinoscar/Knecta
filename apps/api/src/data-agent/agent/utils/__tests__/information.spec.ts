/**
 * DA3.6 (#173) — the information answer's prompt, lineage and empty-pack
 * check, built in code from the context pack.
 */
import { createExplainerNode } from '../../nodes/explainer.node';
import { DataAgentTracer } from '../data-agent-tracer';
import {
  buildInformationPrompt,
  describeDataset,
  describedRelationships,
  INFORMATION_CAVEAT,
  informationLineage,
  informationNoMatchingData,
  informationPackIsEmpty,
  MAX_OTHER_FIELD_NAMES,
} from '../information';

const EDGE = {
  relationshipName: 'orders_store',
  fromDataset: 'orders',
  toDataset: 'stores',
  fromColumns: ['store_id'],
  toColumns: ['store_id'],
  aiContext: 'The store that sold the order.',
};
const OUTSIDE_EDGE = { ...EDGE, relationshipName: 'stores_region', fromDataset: 'stores', toDataset: 'regions' };

function ds(name: string, yaml: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    source: `shop.${name}`,
    description: `The ${name} table.`,
    yaml,
    role: 'candidate',
    matchedFields: [] as string[],
    score: 1,
    reasons: ['retrieved'],
    trimmed: false,
    ...overrides,
  } as any;
}

const ORDERS_YAML =
  'name: orders\nlabel: Sales orders\nai_context:\n  synonyms: [purchases]\nfields:\n' +
  '  - name: order_id\n  - name: store_id\n    description: Store that sold the order.\n' +
  '  - name: status\n    label: Order status\n    description: Completed, Shipped or Cancelled.\n    ai_context:\n      synonyms: [state of order]\n';

function pack(overrides: Record<string, unknown> = {}) {
  return {
    datasets: [
      ds('orders', ORDERS_YAML, { matchedFields: ['status', 'store_id'] }),
      ds('stores', 'name: stores\nfields:\n  - name: store_id\n  - name: store_name\n', { role: 'bridge', score: 0 }),
    ],
    joins: { status: 'ok' },
    relationships: [EDGE, OUTSIDE_EDGE],
    metrics: [
      { name: 'net_revenue', description: 'Revenue of orders not cancelled.', expression: 'SUM(x)', synonyms: ['net sales'], aiContext: 'Excludes cancelled.', matched: true },
      { name: 'order_count', description: 'Number of orders.', expression: 'COUNT(DISTINCT orders.order_id)', synonyms: [], aiContext: '', matched: false },
    ],
    modelContext: 'A retail business.',
    fieldValues: [
      { dataset: 'orders', field: 'status', values: ['Completed', 'Cancelled'], distinctCount: 2 },
      { dataset: 'regions', field: 'name', values: ['West'], distinctCount: 1 },
    ],
    ...overrides,
  } as any;
}

describe('information utilities (DA3.6)', () => {
  it('describes a dataset with its matched fields from the YAML', () => {
    const d = describeDataset(pack().datasets[0]);
    expect(d).toMatchObject({ label: 'Sales orders', synonyms: ['purchases'], otherFields: ['order_id'] });
    expect(d.matchedFields).toEqual([
      { name: 'status', label: 'Order status', description: 'Completed, Shipped or Cancelled.', synonyms: ['state of order'] },
      { name: 'store_id', label: null, description: 'Store that sold the order.', synonyms: [] },
    ]);
  });

  it('survives unparseable YAML and caps the other field names', () => {
    const broken = describeDataset(ds('x', ':\n  - [', { matchedFields: ['a'] }));
    expect(broken.matchedFields).toEqual([{ name: 'a', label: null, description: null, synonyms: [] }]);
    const many = Array.from({ length: MAX_OTHER_FIELD_NAMES + 5 }, (_, i) => `  - name: f${i}`).join('\n');
    const wide = describeDataset(ds('w', `name: w\nfields:\n${many}\n`));
    expect(wide.otherFields).toHaveLength(MAX_OTHER_FIELD_NAMES);
    expect(wide.otherFieldsTruncated).toBe(true);
  });

  it('keeps only relationships between described datasets', () => {
    expect(describedRelationships(pack()).map((e) => e.relationshipName)).toEqual(['orders_store']);
  });

  it('builds lineage from the datasets and relationships described, with no rows', () => {
    expect(informationLineage(pack())).toEqual({
      datasets: ['orders', 'stores'],
      joins: [{ from: 'orders', to: 'stores', on: 'store_id = store_id' }],
      timeWindow: null,
      filters: [],
      grain: '',
      rowCount: null,
    });
  });

  it('builds the prompt from the pack only', () => {
    const prompt = buildInformationPrompt({ userQuestion: 'What does net revenue mean?', pack: pack() });
    expect(prompt).toContain('What does net revenue mean?');
    expect(prompt).toContain('A retail business.');
    expect(prompt).toContain('### orders (Sales orders)');
    expect(prompt).toContain('`status` (Order status): Completed, Shipped or Cancelled. Synonyms: state of order.');
    expect(prompt).toContain('Other fields: order_id');
    expect(prompt).toContain('(included to connect the datasets above)');
    // Matched metrics with expression; others by name and description only
    expect(prompt).toContain('- **net_revenue**: Revenue of orders not cancelled.\n  Expression: `SUM(x)`');
    expect(prompt).toContain('- **order_count**: Number of orders.');
    expect(prompt).not.toContain('COUNT(DISTINCT orders.order_id)');
    expect(prompt).toContain('orders (many) → stores (one), on orders.store_id = stores.store_id. The store that sold the order.');
    expect(prompt).not.toContain('stores_region');
    // Only the pack's small value lists, for described datasets
    expect(prompt).toContain('- orders.status: "Completed", "Cancelled"');
    expect(prompt).not.toContain('"West"');
    expect(prompt).toContain('If nothing above is relevant to the question');
    expect(prompt).toContain('Do not state numbers');
  });

  it('says when datasets cannot be connected', () => {
    const prompt = buildInformationPrompt({
      userQuestion: 'How are orders linked to stores?',
      pack: pack({ relationships: [], joins: { status: 'not_connected', disconnected: [['orders', 'stores']] } }),
    });
    expect(prompt).toContain('None declared among these datasets.');
    expect(prompt).toContain('No declared path connects: orders and stores.');
  });

  it('treats a pack with no dataset and no metric as empty', () => {
    expect(informationPackIsEmpty(pack())).toBe(false);
    expect(informationPackIsEmpty(pack({ datasets: [] }))).toBe(false);
    expect(informationPackIsEmpty(pack({ datasets: [], metrics: [] }))).toBe(true);
    expect(informationPackIsEmpty(null)).toBe(true);
    expect(informationNoMatchingData(null)).toMatchObject({ reason: 'no_matching_data', missingConcepts: [], availableDatasets: [] });
  });
});

describe('Explainer information case (DA3.6)', () => {
  const baseState = (contextPack: any) =>
    ({
      userQuestion: 'What does net revenue mean?',
      conversationContext: '',
      plan: { complexity: 'information', steps: [], ambiguities: [] },
      contextPack,
      cannotAnswer: null,
      conceptCoverage: null,
    }) as any;

  it('writes one call with purpose information_narrative and the information caveat', async () => {
    const emit = jest.fn();
    const tracer = new DataAgentTracer('msg-1', 'openai', 'm', undefined, emit);
    const llm = { invoke: jest.fn(async () => ({ content: 'Net revenue excludes cancelled orders.' })) };
    const result = await createExplainerNode(llm, {} as any, emit, tracer)(baseState(pack()));

    expect(tracer.getTraces().map((t) => t.purpose)).toEqual(['information_narrative']);
    expect(result.explainerOutput).toMatchObject({
      narrative: 'Net revenue excludes cancelled orders.',
      caveats: [INFORMATION_CAVEAT],
      charts: [],
    });
  });

  it('states the coverage caveat when the concept check could not run', async () => {
    const emit = jest.fn();
    const tracer = new DataAgentTracer('msg-1', 'openai', 'm', undefined, emit);
    const llm = { invoke: jest.fn(async () => ({ content: 'ok' })) };
    const result = await createExplainerNode(llm, {} as any, emit, tracer)({
      ...baseState(pack()),
      conceptCoverage: { checked: false, missing: [] },
    });
    expect(result.explainerOutput?.caveats).toHaveLength(2);
    expect(result.explainerOutput?.caveats[1]).toBe(INFORMATION_CAVEAT);
  });

  it('refuses with no_matching_data, without an LLM call, when the pack is empty', async () => {
    const emit = jest.fn();
    const tracer = new DataAgentTracer('msg-1', 'openai', 'm', undefined, emit);
    const llm = { invoke: jest.fn() };
    const result = await createExplainerNode(llm, {} as any, emit, tracer)(baseState(pack({ datasets: [], metrics: [] })));

    expect(llm.invoke).not.toHaveBeenCalled();
    expect(result.cannotAnswer).toMatchObject({ reason: 'no_matching_data' });
    expect(result.explainerOutput?.narrative).toContain('I cannot answer this question');
  });
});
