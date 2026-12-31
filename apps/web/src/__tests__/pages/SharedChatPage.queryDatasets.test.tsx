/** Shared chats over a query dataset (#674): the refusal in words, the line under the SQL, no way into the model. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type React from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { render } from '../utils/test-utils';
import SharedChatPage from '../../pages/SharedChatPage';
import * as api from '../../services/api';
import type { SharedChatData } from '../../types';

vi.mock('@mui/x-charts', () => ({ BarChart: () => <div />, LineChart: () => <div />, PieChart: () => <div />, ScatterChart: () => <div /> }));
vi.mock('react-syntax-highlighter', () => ({ Prism: ({ children }: { children?: React.ReactNode }) => <pre>{children}</pre> }));
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({ oneDark: {} }));
vi.mock('../../services/api', () => ({ getSharedChat: vi.fn(), getSemanticModel: vi.fn() }));
vi.mock('react-router-dom', async () => ({
  ...(await vi.importActual<typeof import('react-router-dom')>('react-router-dom')),
  useParams: vi.fn().mockReturnValue({ shareToken: 'abc123def456' }),
}));

const SQL = 'SELECT region, SUM(total) AS revenue FROM active_orders GROUP BY region';

const shared = (content: string, metadata: object) =>
  ({
    chatName: 'Revenue', ontologyName: 'Sales', sharedAt: '2026-12-24T12:00:00Z',
    messages: [
      { role: 'user', content: 'Revenue by region?', status: 'complete', createdAt: '2026-12-24T12:00:00Z' },
      { role: 'assistant', content, status: 'complete', createdAt: '2026-12-24T12:01:00Z', metadata },
    ],
  }) as unknown as SharedChatData;

const evidence = {
  concepts: [], path: [], mappings: [], metrics: [], datasets: ['active_orders'], columns: [], joins: [], filters: [], timeWindow: null, grain: null,
  queries: [{ sql: SQL, engine: 'warehouse', rowCount: 4, truncated: false }], checks: [], caveats: [], source: 'parsed_sql',
};

describe('SharedChatPage: query datasets', () => {
  beforeEach(() => vi.clearAllMocks());

  it('words the refusal and names the dataset, with no link into the model', async () => {
    vi.mocked(api.getSharedChat).mockResolvedValue(
      shared('I cannot answer this question.', { cannotAnswer: { reason: 'dataset_query_refused', missingDatasets: ['active_orders'] } }),
    );
    render(<SharedChatPage />);
    expect(await screen.findByTestId('dataset-query-refusal')).toHaveTextContent('the query behind the table active_orders is not read-only any more');
    expect(screen.queryByRole('link', { name: 'Open the table', hidden: true })).not.toBeInTheDocument();
    expect(screen.queryByText('dataset_query_refused')).not.toBeInTheDocument();
    expect(api.getSemanticModel).not.toHaveBeenCalled();
  });

  it('words the refusal of a request to change data (#856)', async () => {
    vi.mocked(api.getSharedChat).mockResolvedValue(
      shared('I can only read data. I cannot change, add or delete anything in the warehouse.', { cannotAnswer: { reason: 'read_only' } }),
    );
    render(<SharedChatPage />);
    expect(await screen.findByText(/it asks to change data, and data can only be read/)).toBeInTheDocument();
    expect(screen.queryByText(/read_only/)).not.toBeInTheDocument();
  });

  it('says under the SQL which query datasets the statement reads, when the share says so', async () => {
    vi.mocked(api.getSharedChat).mockResolvedValue(
      shared('Revenue by region.', { evidence, executedQueries: [{ sql: SQL, kind: 'answer', origin: 'model', rowCount: 4, queryDatasets: ['active_orders'] }] }),
    );
    render(<SharedChatPage />);
    fireEvent.click(await screen.findByRole('button', { name: /how this was answered|^details/i, hidden: true }));
    expect(await screen.findByTestId('query-datasets-note')).toHaveTextContent(
      'Reads the table from a query: active_orders. Its query is added by Knecta when the statement runs.',
    );
  });
});
