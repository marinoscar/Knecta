// A message as a record, for a reader who is not in the chat (ANS.6, #977).
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../../../__tests__/utils/test-utils';
import { ChatMessage } from '../ChatMessage';
import type { DataChatMessage } from '../../../types';

vi.mock('@mui/x-charts', () => ({ BarChart: () => <div />, LineChart: () => <div />, PieChart: () => <div />, ScatterChart: () => <div /> }));

const message = (over: Partial<DataChatMessage>): DataChatMessage => ({ id: 'a1', chatId: 'c1', role: 'assistant', content: 'Centro leads.', status: 'complete', createdAt: '2026-12-24T15:16:00Z', ...over });
/** Everything the chat hands over. */
const actions = {
  onClarificationAnswer: vi.fn(),
  onProceedWithAssumptions: vi.fn(),
  onMarkVerified: vi.fn(),
  onViewSql: vi.fn(),
  onViewFindingQueries: vi.fn(),
  answerActions: <button>Investigate further</button>,
  feedbackChatId: 'c1',
  checkModelId: 'sm1',
};
const CARD = {
  stepResults: [{ stepId: 1, description: 'Revenue by store', strategy: 'sql', sqlResult: { rowCount: 1, columns: ['store'], data: 'store\nCentro' }, resultRows: { columns: ['store'], rows: [['Centro']], rowCount: 1, truncated: false } }],
} as unknown as DataChatMessage['metadata'];

describe('ChatMessage readOnly', () => {
  it.each([
    ['a text answer', message({})],
    ['an answer card', message({ metadata: CARD })],
  ])('shows %s without its actions, whatever it is given', (_name, value) => {
    const { unmount } = render(<ChatMessage message={value} {...actions} />);
    // The chat offers them: the check below is not empty
    expect(screen.getByRole('button', { name: 'Save as verified query' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Investigate further' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Helpful/ })).toBeInTheDocument();
    unmount();

    render(<ChatMessage message={value} {...actions} readOnly />);
    expect(screen.getByText('Centro leads.')).toBeInTheDocument();
    for (const name of ['Save as verified query', 'Investigate further', /Helpful/, /Not right/, 'View SQL']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('shows a clarification without a way to answer it', () => {
    const clarification = message({
      status: 'clarification_needed',
      metadata: { clarificationQuestions: [{ question: 'Which date?', assumption: 'Order date', options: [{ label: 'Order date', interpretation: 'when it was placed' }] }] } as DataChatMessage['metadata'],
    });
    render(<ChatMessage message={clarification} {...actions} readOnly />);
    expect(screen.getByText(/Which date\?/)).toBeInTheDocument();
    expect(screen.getByText('Order date: when it was placed')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
