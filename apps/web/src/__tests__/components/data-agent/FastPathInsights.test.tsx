/**
 * DA2.13 (#121) — fast path in the web: old stored messages still render,
 * simple-tier messages show lineage, the plan step, the join graph and the route.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { AgentInsightsPanel } from '../../../components/data-agent/AgentInsightsPanel';
import {
  describeRouting,
  extractJoinPlan,
  extractPhaseDetails,
  extractPlan,
  extractRouting,
  visiblePhaseDetails,
} from '../../../components/data-agent/insightsUtils';
import {
  extractPlanFromTraces,
  extractSqlQueriesFromTraces,
} from '../../../components/data-agent/traceInsightsParser';
import type { DataChatMessage, DataAgentStreamEvent, LlmTraceRecord } from '../../../types';

vi.mock('../../../hooks/useElapsedTimer', () => ({
  useElapsedTimer: vi.fn(() => '--'),
}));

const JOIN_PLAN = {
  version: 2 as const,
  relevantDatasets: [
    { name: 'orders', description: 'Orders', source: 'shop.orders' },
    { name: 'customers', description: 'Customers', source: 'shop.customers' },
  ],
  joinPaths: [
    {
      datasets: ['orders', 'customers'],
      edges: [
        { fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'], relationshipName: 'orders_customer' },
      ],
    },
  ],
  notes: '',
  steps: [
    {
      stepId: 1,
      strategy: 'sql',
      datasets: ['orders', 'customers'],
      bridgeDatasets: [],
      status: 'ok',
      tree: null,
      alternatives: [],
      droppedDatasets: [],
      warnings: [],
      relationshipsUsed: ['orders_customer'],
    },
  ],
};

const ROUTING = { fastPath: true, route: 'simple', tier: 'simple', escalated: false, repairs: 0 } as const;

function message(metadata: Record<string, any>): DataChatMessage {
  return {
    id: 'msg-1',
    chatId: 'chat-1',
    role: 'assistant',
    content: 'Texas leads revenue.',
    status: 'complete',
    createdAt: new Date().toISOString(),
    metadata: metadata as any,
  };
}

const SIMPLE_METADATA = {
  durationMs: 4000,
  tokensUsed: { prompt: 900, completion: 300, total: 1200 },
  plan: {
    complexity: 'simple',
    intent: 'Revenue by state',
    steps: [{ id: 1, description: 'Revenue by customer state', strategy: 'sql' }],
  },
  joinPlan: JOIN_PLAN,
  stepResults: [
    { stepId: 1, description: 'Revenue by customer state', strategy: 'sql', sqlResult: { rowCount: 2, columns: ['state', 'revenue'], data: '' } },
  ],
  toolCalls: [{ phase: 'executor', stepId: 1, name: 'query_database', args: { sql: 'SELECT 1' }, result: '2 rows' }],
  verificationReport: { status: 'passed', passed: true, checks: [{ name: 'grain', passed: true, message: 'ok' }] },
  dataLineage: {
    datasets: ['orders', 'customers'],
    joins: [{ from: 'orders', to: 'customers', on: 'customer_id = customer_id' }],
    grain: 'per state',
    rowCount: 2,
  },
  routing: ROUTING,
};

describe('Fast path insights (DA2.13)', () => {
  it('renders an old stored message (no routing, Navigator era) without a route section', () => {
    const old = message({
      durationMs: 9000,
      plan: { complexity: 'analytical', intent: 'x', steps: [{ id: 1, description: 'Get data', strategy: 'sql' }] },
      toolCalls: [{ phase: 'navigator', name: 'list_datasets', args: {}, result: '[]' }],
      dataLineage: { datasets: ['orders'], joins: [], grain: 'order', rowCount: 3 },
    });
    render(<AgentInsightsPanel messages={[old]} streamEvents={[]} isStreaming={false} onClose={() => {}} />);

    expect(screen.getByText('Get data')).toBeInTheDocument();
    expect(screen.getByText('Data Lineage')).toBeInTheDocument();
    expect(screen.queryByTestId('routing-section')).not.toBeInTheDocument();
  });

  it('shows the plan step, lineage, join graph and route of a stored simple-tier message', () => {
    render(
      <AgentInsightsPanel messages={[message(SIMPLE_METADATA)]} streamEvents={[]} isStreaming={false} onClose={() => {}} />,
    );

    expect(screen.getAllByText('Revenue by customer state').length).toBeGreaterThan(0);
    expect(screen.getByText('Data Lineage')).toBeInTheDocument();
    expect(screen.getByTestId('routing-section')).toHaveTextContent('Simple (one query)');
    expect(screen.getAllByText(/orders/).length).toBeGreaterThan(0);
  });

  it('shows an escalation with its reason', () => {
    const escalated = message({
      ...SIMPLE_METADATA,
      routing: { ...ROUTING, tier: 'analytical', escalated: true, repairs: 1, escalationReason: 'the query failed its checks twice' },
    });
    render(<AgentInsightsPanel messages={[escalated]} streamEvents={[]} isStreaming={false} onClose={() => {}} />);

    expect(screen.getByTestId('routing-section')).toHaveTextContent('Escalated from simple to analytical');
    expect(screen.getByText('the query failed its checks twice')).toBeInTheDocument();
  });

  it('reads the plan, join plan and routing from live router and validate artifacts', () => {
    const plan = SIMPLE_METADATA.plan;
    const events: DataAgentStreamEvent[] = [
      { type: 'phase_start', phase: 'router' },
      { type: 'phase_artifact', phase: 'router', artifact: { routing: ROUTING, plan } as any },
      { type: 'phase_complete', phase: 'router' },
      { type: 'phase_start', phase: 'validate' },
      { type: 'phase_artifact', phase: 'validate', artifact: { ...JOIN_PLAN, routing: { ...ROUTING, repairs: 1 } } as any },
      { type: 'phase_complete', phase: 'validate' },
      { type: 'phase_start', phase: 'executor' },
    ];
    expect(extractPlan(events, null, true)).toEqual(plan);
    expect(extractJoinPlan(events, null, true)?.joinPaths).toHaveLength(1);
    expect(extractRouting(events, null, true)).toMatchObject({ tier: 'simple', repairs: 1 });

    // The analytical phases the simple tier skips are hidden
    const phases = extractPhaseDetails(events, null, true).map((p) => p.phase);
    expect(phases).toEqual(['router', 'validate', 'executor', 'verifier', 'explainer']);
  });

  it('keeps the Planner phases for the analytical tier and hides unused fast path phases', () => {
    const pending = (phase: string) => ({ phase, status: 'pending' });
    expect(
      visiblePhaseDetails([pending('router'), { phase: 'planner', status: 'active' }, pending('validate'), pending('sql_builder')]).map((p) => p.phase),
    ).toEqual(['planner', 'sql_builder']);
  });

  it('prefers the grounding artifact after an escalation', () => {
    const events: DataAgentStreamEvent[] = [
      { type: 'phase_artifact', phase: 'validate', artifact: { routing: { ...ROUTING, escalated: true } } as any },
      { type: 'phase_artifact', phase: 'grounding', artifact: { ...JOIN_PLAN, notes: 'grounded' } as any },
    ];
    expect(extractJoinPlan(events, null, true)?.notes).toBe('grounded');
  });

  it('describes routings', () => {
    expect(describeRouting({ ...ROUTING })).toBe('Simple (one query)');
    expect(describeRouting({ ...ROUTING, repairs: 1 })).toBe('Simple (one query) · repaired once');
    expect(describeRouting({ fastPath: false, route: null, tier: 'analytical', escalated: false, repairs: 0 })).toBe(
      'Analytical (multi-step) · fast path off',
    );
    expect(describeRouting({ fastPath: true, route: null, tier: 'analytical', escalated: true, repairs: 0 })).toBe(
      'Analytical (router unavailable)',
    );
  });
});

describe('Fast path traces (DA2.13)', () => {
  const trace = (overrides: Partial<LlmTraceRecord>): LlmTraceRecord =>
    ({
      id: 't',
      messageId: 'msg-1',
      phase: 'router',
      callIndex: 0,
      purpose: 'route',
      provider: 'openai',
      model: 'gpt',
      structuredOutput: true,
      promptMessages: [],
      responseContent: '',
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      startedAt: '2026-12-14T00:00:00.000Z',
      completedAt: '2026-12-14T00:00:01.000Z',
      durationMs: 1000,
      ...overrides,
    }) as LlmTraceRecord;

  const routerTrace = trace({
    responseContent: JSON.stringify({
      route: 'simple',
      intent: 'Revenue by state',
      query: { sql: 'SELECT 1', description: 'Revenue by customer state' },
    }),
  });

  it('builds the one-step plan and the SQL from the router trace', () => {
    expect(extractPlanFromTraces([routerTrace])).toEqual({
      complexity: 'simple',
      intent: 'Revenue by state',
      steps: [{ id: 1, description: 'Revenue by customer state', strategy: 'sql' }],
    });
    expect(extractSqlQueriesFromTraces([routerTrace])).toEqual([
      { stepId: 1, sql: 'SELECT 1', description: 'Revenue by customer state' },
    ]);
  });

  it('shows the repaired query when the validate phase repaired it', () => {
    const repair = trace({
      phase: 'validate',
      purpose: 'simple_query_repair',
      callIndex: 1,
      responseContent: JSON.stringify({ sql: 'SELECT 2', description: 'Repaired' }),
    });
    expect(extractSqlQueriesFromTraces([routerTrace, repair])).toEqual([{ stepId: 1, sql: 'SELECT 2', description: 'Repaired' }]);
  });

  it('prefers the Planner trace after an escalation', () => {
    const planner = trace({
      phase: 'planner',
      purpose: 'plan_generation',
      responseContent: JSON.stringify({ complexity: 'analytical', intent: 'i', steps: [{ id: 1, description: 'Step', strategy: 'sql' }] }),
    });
    expect(extractPlanFromTraces([routerTrace, planner])?.complexity).toBe('analytical');
  });
});
