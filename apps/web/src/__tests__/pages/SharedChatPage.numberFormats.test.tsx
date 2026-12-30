/** A shared chat's result table writes numbers in their column's format (NF.2). */
import { describe, it, expect, vi } from 'vitest';
import type React from 'react';
import { screen, within } from '@testing-library/react';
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

describe('SharedChatPage: number formats', () => {
  it('carries the columns of a step, so a year reads without a separator', async () => {
    vi.mocked(api.getSharedChat).mockResolvedValue({
      chatName: 'Sales by year', ontologyName: 'Sales', sharedAt: '2026-12-24T12:00:00Z',
      messages: [
        { role: 'user', content: 'Sales by year?', status: 'complete', createdAt: '2026-12-24T12:00:00Z' },
        {
          role: 'assistant', content: 'By year.', status: 'complete', createdAt: '2026-12-24T12:01:00Z',
          metadata: {
            stepResults: [{
              stepId: 1, description: 'Sales by year', strategy: 'sql',
              sqlResult: { rowCount: 1, columns: ['order_year', 'total'], data: '', rows: [[2023, '12480350.75']] },
              columns: [
                { name: 'order_year', label: 'Order year', type: 'number', format: { kind: 'year', source: 'sql' } },
                { name: 'total', label: 'Total', type: 'number', format: { kind: 'amount', decimals: 2, source: 'sql' } },
              ],
            }],
          },
        },
      ],
    } as unknown as SharedChatData);
    render(<SharedChatPage />);
    const table = await screen.findByRole('table', { hidden: true });
    expect(within(table).getAllByRole('cell', { hidden: true }).map((c) => c.textContent)).toEqual(['2023', '12,480,350.75']);
    expect(within(table).getByRole('button', { name: 'Order year', hidden: true })).toBeInTheDocument();
  });
});
