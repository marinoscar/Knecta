import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../../__tests__/utils/test-utils';
import { EvidenceReceipt, EVIDENCE_CHECK_DISPLAY, answerFacts } from '../EvidenceReceipt';
import { AnswerLimitations } from '../AnswerLimitations';
import { ChatMessage } from '../ChatMessage';
import { VERIFICATION_STATUS_DISPLAY } from '../verificationStatus';
import type { DataChatMessage, Evidence, SharedEvidence } from '../../../types';

vi.mock('@mui/x-charts', () => ({
  BarChart: () => <div />,
  LineChart: () => <div />,
  PieChart: () => <div />,
  ScatterChart: () => <div />,
}));
vi.mock('react-syntax-highlighter', () => ({
  Prism: ({ children }: any) => <pre>{children}</pre>,
}));
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({
  oneDark: {},
}));

const SQL = 'SELECT t.region, SUM(o.net_amount) AS revenue FROM orders o JOIN territories t ON t.id = o.territory_id GROUP BY t.region';

function fullEvidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    concepts: [{ name: 'Order', definition: 'A confirmed purchase by a customer.', rulesApplied: [] }],
    path: ['An order is placed in a territory.'],
    mappings: [],
    metrics: [
      { name: 'net_revenue', expression: 'SUM(orders.net_amount)', fingerprint: 'a', usage: 'verbatim' },
      { name: 'order_count', expression: 'COUNT(DISTINCT orders.id)', fingerprint: 'b', usage: 'adapted' },
    ],
    datasets: ['orders', 'territories'],
    columns: ['orders.net_amount', 'territories.region'],
    joins: [{ relationship: 'order_territory', from: 'orders', to: 'territories', on: 'orders.territory_id = territories.id' }],
    filters: [
      { column: 'territories.region', operator: '=', value: "'Permian'", resolvedFrom: 'value_index' },
      { column: 'orders.status', operator: '<>', value: "'cancelled'" },
    ],
    timeWindow: 'Q3 2026',
    grain: 'region',
    queries: [{ queryId: 'step-1', sql: SQL, engine: 'warehouse', rowCount: 4, truncated: false, executedAt: '2026-12-01T10:00:00Z' }],
    verifiedQuery: { id: 'vq-1', question: 'Net revenue by region for a quarter', verifiedBy: 'Maria Lopez', verifiedAt: '2026-11-20T10:00:00Z' },
    checks: [
      { name: 'join_check (step 1)', outcome: 'ok', detail: 'Every join is declared.' },
      { name: 'metric_conformance', outcome: 'finding', detail: 'order_count was not applied as defined.' },
      { name: 'row_count', outcome: 'failed' },
    ],
    caveats: [],
    source: 'parsed_sql',
    ...overrides,
  };
}

const empty: Evidence = {
  concepts: [], path: [], mappings: [], metrics: [], datasets: [], columns: [], joins: [], filters: [],
  timeWindow: null, grain: null, queries: [], checks: [], caveats: [], source: 'parsed_sql',
};

async function openReceipt() {
  await userEvent.click(screen.getByRole('button', { name: /how this was answered/i }));
}

describe('AnswerLimitations', () => {
  it('lists each caveat as one line under a "Limitations" heading', () => {
    render(<AnswerLimitations caveats={['December is not complete.', 'The result was truncated to 1,000 rows.']} />);
    const section = screen.getByTestId('answer-limitations');
    expect(within(section).getByRole('heading', { name: 'Limitations' })).toBeInTheDocument();
    const items = within(section).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual(['December is not complete.', 'The result was truncated to 1,000 rows.']);
  });

  it.each([[undefined], [null], [[]], [['', '  ']]])('renders nothing for %j', (caveats) => {
    render(<AnswerLimitations caveats={caveats as string[] | null | undefined} />);
    expect(screen.queryByTestId('answer-limitations')).not.toBeInTheDocument();
    expect(screen.queryByText('Limitations')).not.toBeInTheDocument();
  });
});

describe('EvidenceReceipt', () => {
  it('renders nothing without evidence', () => {
    render(<EvidenceReceipt evidence={undefined} />);
    expect(screen.queryByTestId('evidence-receipt')).not.toBeInTheDocument();
  });

  it('is closed by default', () => {
    render(<EvidenceReceipt evidence={fullEvidence()} />);
    const toggle = screen.getByRole('button', { name: /how this was answered/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('SUM(orders.net_amount)')).not.toBeInTheDocument();
  });

  it('renders every part when opened', async () => {
    render(<EvidenceReceipt evidence={fullEvidence()} />);
    await openReceipt();

    // Definitions: concept, metric name, expression and usage
    const defs = screen.getByRole('region', { name: 'Definitions' });
    expect(within(defs).getByText('A confirmed purchase by a customer.')).toBeInTheDocument();
    expect(within(defs).getByText('net_revenue')).toBeInTheDocument();
    expect(within(defs).getByText('SUM(orders.net_amount)')).toBeInTheDocument();
    expect(within(defs).getByText('used as defined')).toBeInTheDocument();
    expect(within(defs).getByText('adapted')).toBeInTheDocument();

    // Data: datasets and columns
    const data = screen.getByRole('region', { name: 'Data' });
    expect(within(data).getByText('orders')).toBeInTheDocument();
    expect(within(data).getByText('territories')).toBeInTheDocument();
    expect(within(data).getByText('orders.net_amount, territories.region')).toBeInTheDocument();

    // Joins: the business sentence and the declared join
    const joins = screen.getByRole('region', { name: 'Joins' });
    expect(within(joins).getByText('An order is placed in a territory.')).toBeInTheDocument();
    expect(within(joins).getByText(/orders → territories/)).toBeInTheDocument();
    expect(within(joins).getByText('orders.territory_id = territories.id')).toBeInTheDocument();

    // Filters and time window, with the value index origin
    const filters = screen.getByRole('region', { name: 'Filters and time window' });
    expect(within(filters).getByText("territories.region = 'Permian'")).toBeInTheDocument();
    expect(within(filters).getByText(/matched from stored values/)).toBeInTheDocument();
    expect(within(filters).getAllByText(/matched from stored values/)).toHaveLength(1);
    expect(within(filters).getByText('Time window: Q3 2026')).toBeInTheDocument();

    // Verified query: question, who and when
    const vq = screen.getByRole('region', { name: 'Verified query' });
    expect(within(vq).getByText('“Net revenue by region for a quarter”')).toBeInTheDocument();
    expect(within(vq).getByText(/Verified by Maria Lopez on/)).toBeInTheDocument();

    // Checks with outcome labels
    const checks = screen.getByRole('region', { name: 'Checks' });
    expect(within(checks).getByText('Join check (step 1)')).toBeInTheDocument();
    expect(within(checks).getByText('Passed')).toBeInTheDocument();
    expect(within(checks).getByText('Finding')).toBeInTheDocument();
    expect(within(checks).getByText('Failed')).toBeInTheDocument();

    // SQL with the copy action
    const sql = screen.getByRole('region', { name: 'SQL' });
    expect(within(sql).getByText(SQL)).toBeInTheDocument();
    expect(within(sql).getByText('4 rows')).toBeInTheDocument();

    // Parsed SQL: no declaration note
    expect(screen.queryByTestId('evidence-declared')).not.toBeInTheDocument();
  });

  it('copies the SQL', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<EvidenceReceipt evidence={fullEvidence()} />);
    await openReceipt();
    await userEvent.click(screen.getByRole('button', { name: 'Copy SQL' }));
    expect(writeText).toHaveBeenCalledWith(SQL);
  });

  it('hides parts that are empty', async () => {
    render(<EvidenceReceipt evidence={{ ...empty, datasets: ['orders'] }} />);
    await openReceipt();
    expect(screen.getByRole('region', { name: 'Data' })).toBeInTheDocument();
    for (const name of ['Definitions', 'Joins', 'Filters and time window', 'Verified query', 'Checks', 'SQL']) {
      expect(screen.queryByRole('region', { name })).not.toBeInTheDocument();
    }
  });

  it('shows the join as from → to on columns when there is no business sentence', async () => {
    render(<EvidenceReceipt evidence={fullEvidence({ path: [] })} />);
    await openReceipt();
    const joins = screen.getByRole('region', { name: 'Joins' });
    expect(within(joins).getAllByRole('listitem')).toHaveLength(1);
    expect(within(joins).getByRole('listitem')).toHaveTextContent('orders → territories on orders.territory_id = territories.id');
  });

  it('notes a receipt that comes from the model\'s declaration', async () => {
    render(
      <EvidenceReceipt
        evidence={fullEvidence({ source: 'declared', filters: [{ column: '', operator: 'declared', value: 'only open orders' }] })}
      />,
    );
    await openReceipt();
    expect(screen.getByTestId('evidence-declared')).toHaveTextContent("From the model's declaration");
    expect(screen.getByText('only open orders')).toBeInTheDocument();
  });

  it('renders the share view evidence (no ids, timings or names)', async () => {
    const { queries, verifiedQuery, ...rest } = fullEvidence();
    const shared: SharedEvidence = {
      ...rest,
      queries: queries.map(({ queryId, executedAt, ...q }) => q),
      verifiedQuery: { question: verifiedQuery!.question, verifiedAt: verifiedQuery!.verifiedAt },
    };
    render(<EvidenceReceipt evidence={shared} />);
    await openReceipt();
    const vq = screen.getByRole('region', { name: 'Verified query' });
    expect(within(vq).queryByText(/Maria Lopez/)).not.toBeInTheDocument();
    expect(within(vq).getByText(/^Verified on/)).toBeInTheDocument();
    expect(screen.getByText(SQL)).toBeInTheDocument();
  });

  it('uses the verification status colours for check outcomes', () => {
    expect(EVIDENCE_CHECK_DISPLAY.ok.color).toBe(VERIFICATION_STATUS_DISPLAY.passed.color);
    expect(EVIDENCE_CHECK_DISPLAY.failed.color).toBe(VERIFICATION_STATUS_DISPLAY.failed.color);
    expect(EVIDENCE_CHECK_DISPLAY.inconclusive.color).toBe(VERIFICATION_STATUS_DISPLAY.inconclusive.color);
    expect(EVIDENCE_CHECK_DISPLAY.not_applicable.color).toBe(VERIFICATION_STATUS_DISPLAY.skipped.color);
  });
});

describe('answerFacts', () => {
  it('reads from the evidence when present', () => {
    expect(
      answerFacts({
        evidence: fullEvidence(),
        dataLineage: { datasets: ['x'], rowCount: 99, grain: 'old' },
      }),
    ).toBe('2 dataset(s) · 4 rows · region');
  });

  it('falls back to the data lineage', () => {
    expect(answerFacts({ dataLineage: { datasets: ['orders'], rowCount: 7, grain: 'day' } })).toBe('1 dataset(s) · 7 rows · day');
    expect(answerFacts({})).toBeNull();
  });
});

describe('ChatMessage with evidence', () => {
  function assistant(metadata: DataChatMessage['metadata'], status: DataChatMessage['status'] = 'complete'): DataChatMessage {
    return { id: 'm', chatId: 'c', role: 'assistant', content: 'Answer text', status, createdAt: '2026-12-01T10:00:00Z', metadata };
  }

  it('shows limitations and the receipt on a completed answer', () => {
    render(
      <ChatMessage
        message={assistant({
          caveats: ['December is not complete.'],
          evidence: fullEvidence(),
          verificationReport: { status: 'passed', passed: true, checks: [] },
        })}
      />,
    );
    expect(screen.getByTestId('answer-limitations')).toHaveTextContent('December is not complete.');
    expect(screen.getByTestId('evidence-receipt')).toBeInTheDocument();
    expect(screen.getByText('2 dataset(s) · 4 rows · region')).toBeInTheDocument();
  });

  it('falls back to the caveats of the evidence', () => {
    render(<ChatMessage message={assistant({ evidence: fullEvidence({ caveats: ['From the evidence.'] }) })} />);
    expect(screen.getByTestId('answer-limitations')).toHaveTextContent('From the evidence.');
  });

  it('renders an older message without evidence or caveats as before', () => {
    render(
      <ChatMessage
        message={assistant({
          verificationReport: { status: 'passed', passed: true, checks: [] },
          dataLineage: { datasets: ['orders'], joins: [], grain: 'day', rowCount: 3 },
        })}
      />,
    );
    expect(screen.queryByTestId('answer-limitations')).not.toBeInTheDocument();
    expect(screen.queryByTestId('evidence-receipt')).not.toBeInTheDocument();
    expect(screen.getByText('1 dataset(s) · 3 rows · day')).toBeInTheDocument();
  });

  it('shows neither while the answer is being written', () => {
    render(<ChatMessage message={assistant({ caveats: ['x'], evidence: fullEvidence() }, 'generating')} />);
    expect(screen.queryByTestId('answer-limitations')).not.toBeInTheDocument();
    expect(screen.queryByTestId('evidence-receipt')).not.toBeInTheDocument();
  });
});
