import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { AgentInsightsPanel } from '../../../components/data-agent/AgentInsightsPanel';
import { AgentProgressFeed } from '../../../components/data-agent/AgentProgressFeed';
import {
  extractJoinPlan,
  extractPhaseDetails,
  formatRetrievalScore,
} from '../../../components/data-agent/insightsUtils';
import type { DataChatMessage, DataAgentStreamEvent } from '../../../types';

vi.mock('../../../hooks/useElapsedTimer', () => ({
  useElapsedTimer: vi.fn(() => '0:05'),
}));

/** A version 2 join plan (DA2.7): customers ← orders ← order_items → products. */
const groundingArtifact = {
  version: 2,
  relevantDatasets: [
    { name: 'customers', description: 'Customers', source: 'public.customers', yaml: 'name: customers' },
    { name: 'products', description: 'Products', source: 'public.products', yaml: 'name: products' },
    { name: 'order_items', description: 'Order lines', source: 'public.order_items', yaml: 'name: order_items' },
    { name: 'orders', description: 'Orders', source: 'public.orders', yaml: 'name: orders' },
  ],
  joinPaths: [
    {
      datasets: ['customers', 'products', 'order_items', 'orders'],
      edges: [
        { fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['id'], relationshipName: 'orders_customer' },
        { fromDataset: 'order_items', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['id'], relationshipName: 'order_items_order' },
        { fromDataset: 'order_items', toDataset: 'products', fromColumns: ['product_id'], toColumns: ['id'], relationshipName: 'order_items_product' },
      ],
    },
  ],
  notes: '',
  steps: [
    {
      stepId: 1,
      strategy: 'sql',
      datasets: ['customers', 'products'],
      bridgeDatasets: ['order_items', 'orders'],
      status: 'ok',
      tree: {
        datasets: ['customers', 'products', 'order_items', 'orders'],
        bridgeDatasets: ['order_items', 'orders'],
        edges: [
          { fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['id'], relationshipName: 'orders_customer' },
          { fromDataset: 'order_items', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['id'], relationshipName: 'order_items_order' },
          { fromDataset: 'order_items', toDataset: 'products', fromColumns: ['product_id'], toColumns: ['id'], relationshipName: 'order_items_product' },
        ],
      },
      alternatives: [],
      droppedDatasets: [],
      warnings: ['Join through the bridge table(s) order_items, orders: they connect the step\'s datasets.'],
    },
  ],
  warnings: [],
  timings: { resolveMs: 3, totalMs: 7 },
};

function liveMessage(): DataChatMessage {
  return {
    id: 'msg-live',
    chatId: 'chat-1',
    role: 'assistant',
    content: '',
    status: 'generating',
    createdAt: new Date().toISOString(),
    metadata: { startedAt: Date.now() },
  } as DataChatMessage;
}

const liveEvents: DataAgentStreamEvent[] = [
  { type: 'message_start', startedAt: Date.now() },
  { type: 'discovery_start' },
  {
    type: 'discovery_complete',
    embeddingDurationMs: 12,
    vectorSearchDurationMs: 20,
    yamlFetchDurationMs: 5,
    matchedDatasets: [
      { name: 'customers', score: 0.0328 },
      { name: 'products', score: 0.0311 },
    ],
    datasetsWithYaml: 2,
    preferencesLoaded: 0,
    timings: { embeddingMs: 12, retrievalMs: 25, resolveMs: 1, yamlFetchMs: 5, totalMs: 38 },
    retrieval: [
      { node: 'customers.segment', type: 'field', score: 0.0325, source: 'both' },
      { node: 'products', type: 'dataset', score: 0.0311, source: 'vector' },
    ],
  },
  { type: 'phase_start', phase: 'planner' },
  { type: 'phase_complete', phase: 'planner' },
  { type: 'phase_start', phase: 'grounding', description: 'Resolving datasets and join paths from the ontology' },
  { type: 'phase_artifact', phase: 'grounding', artifact: groundingArtifact as unknown as Record<string, unknown> },
  { type: 'phase_complete', phase: 'grounding' },
];

describe('Grounding phase in the web (DA2.7)', () => {
  it('the progress feed names grounding "Finding the data" and still renders an old navigator run', () => {
    const { unmount } = render(
      <AgentProgressFeed
        events={[
          { type: 'phase_start', phase: 'planner' },
          { type: 'phase_complete', phase: 'planner' },
          { type: 'phase_start', phase: 'grounding' },
        ]}
        isStreaming={true}
        messageStatus="generating"
      />,
    );
    expect(screen.getByText('Finding the data')).toBeInTheDocument();
    expect(screen.queryByText(/navigat/i)).not.toBeInTheDocument();
    unmount();

    render(
      <AgentProgressFeed
        events={[
          { type: 'phase_start', phase: 'planner' },
          { type: 'phase_complete', phase: 'planner' },
          { type: 'phase_start', phase: 'navigator' },
        ]}
        isStreaming={false}
        messageStatus="generating"
      />,
    );
    expect(screen.getByText('Finding the data')).toBeInTheDocument();
    expect(screen.queryByText(/navigat/i)).not.toBeInTheDocument();
  });

  it('extractJoinPlan reads the grounding artifact live and the navigator artifact of old runs', () => {
    expect(extractJoinPlan(liveEvents, null, true)?.version).toBe(2);
    const old = { relevantDatasets: [], joinPaths: [], notes: 'old' };
    expect(
      extractJoinPlan([{ type: 'phase_artifact', phase: 'navigator', artifact: old }], null, true),
    ).toEqual(old);
  });

  it('live phase details show Grounding and hide the pending Navigator', () => {
    const details = extractPhaseDetails(liveEvents, null, true);
    const phases = details.map((d) => d.phase);
    expect(phases).toContain('grounding');
    expect(phases).not.toContain('navigator');
    expect(details.find((d) => d.phase === 'grounding')!.status).toBe('complete');
  });

  it('AgentInsightsPanel shows the Grounding section with retrieval hits, the join tree and timings', () => {
    render(
      <AgentInsightsPanel messages={[liveMessage()]} streamEvents={liveEvents} isStreaming={true} onClose={() => {}} />,
    );

    const section = screen.getByTestId('grounding-section');
    const s = within(section);
    expect(s.getByText('Grounding')).toBeInTheDocument();
    // Retrieval hits (RRF scores read as numbers, not percentages)
    expect(s.getByText('customers.segment (field, 0.033)')).toBeInTheDocument();
    // Join tree with bridge tables
    expect(s.getByText('Bridge tables: order_items, orders')).toBeInTheDocument();
    expect(s.getByText('orders.customer_id = customers.id (orders_customer)')).toBeInTheDocument();
    expect(s.getByText('order_items.product_id = products.id (order_items_product)')).toBeInTheDocument();
    expect(s.getByText('join tree')).toBeInTheDocument();
    // Timings
    expect(s.getByText('Join resolution: 3ms')).toBeInTheDocument();
    expect(s.getByText('Grounding: 7ms')).toBeInTheDocument();
    expect(s.getByText('Retrieval: 25ms')).toBeInTheDocument();

    // Discovery chips show the RRF score as a number
    expect(screen.getByText('customers (0.033)')).toBeInTheDocument();
    // The join graph is still available
    expect(screen.getByText('Join Graph')).toBeInTheDocument();
  });

  it('an old message with a navigator phase still renders (no Grounding section)', () => {
    const message: DataChatMessage = {
      id: 'msg-old',
      chatId: 'chat-1',
      role: 'assistant',
      content: 'Old answer',
      status: 'complete',
      createdAt: new Date().toISOString(),
      metadata: {
        durationMs: 4000,
        tokensUsed: { prompt: 10, completion: 5, total: 15 },
        toolCalls: [{ phase: 'navigator', name: 'list_datasets', args: {}, result: '["orders"]' }],
        joinPlan: {
          relevantDatasets: [
            { name: 'orders', description: 'Orders', source: 'public.orders' },
            { name: 'customers', description: 'Customers', source: 'public.customers' },
          ],
          joinPaths: [
            {
              datasets: ['orders', 'customers'],
              edges: [{ fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['id'], relationshipName: 'placed_by' }],
            },
          ],
          notes: 'Navigator findings',
        },
        discovery: {
          embeddingDurationMs: 10,
          vectorSearchDurationMs: 20,
          yamlFetchDurationMs: 5,
          matchedDatasets: [{ name: 'orders', score: 0.92 }],
          datasetsWithYaml: 1,
          preferencesLoaded: 0,
        },
      },
    } as DataChatMessage;

    render(<AgentInsightsPanel messages={[message]} streamEvents={[]} isStreaming={false} onClose={() => {}} />);

    expect(screen.queryByTestId('grounding-section')).not.toBeInTheDocument();
    expect(screen.getByText('Join Graph')).toBeInTheDocument();
    expect(screen.getByText('1 join paths')).toBeInTheDocument();
    expect(screen.getByText('Navigator')).toBeInTheDocument();
    // Cosine scores of old messages still read as percentages
    expect(screen.getByText('orders (92%)')).toBeInTheDocument();
  });

  it('formatRetrievalScore', () => {
    expect(formatRetrievalScore(0.92)).toBe('92%');
    expect(formatRetrievalScore(0.0328)).toBe('0.033');
  });
});
