/** The missing items in a shared chat (#1235): shown to anyone with the link, with no way into the ontology. */
import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';

vi.mock('@mui/x-charts', () => ({ BarChart: () => <div />, LineChart: () => <div />, PieChart: () => <div />, ScatterChart: () => <div /> }));
vi.mock('../../services/api', () => ({ getSharedChat: vi.fn(), getSemanticModel: vi.fn() }));
vi.mock('react-router-dom', async () => ({
  ...(await vi.importActual<typeof import('react-router-dom')>('react-router-dom')),
  useParams: vi.fn().mockReturnValue({ shareToken: 'abc123def456' }),
}));

import SharedChatPage from '../../pages/SharedChatPage';
import * as api from '../../services/api';
import type { SharedChatData } from '../../types';
import { render } from '../utils/test-utils';

const item = { name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: 'How exposed we are if this supplier fails' };
const refusal = { reason: 'no_data_yet', detail: 'No data yet.', concepts: [item] };
const shared = (metadata: object) =>
  ({
    chatName: 'Contracts ending soon', ontologyName: 'Supplier management', sharedAt: '2026-12-24T12:00:00Z',
    messages: [
      { role: 'user', content: 'Which suppliers are high risk?', status: 'complete', createdAt: '2026-12-24T12:00:00Z' },
      { role: 'assistant', content: 'There is no data for this yet.', status: 'complete', createdAt: '2026-12-24T12:01:00Z', metadata },
    ],
  }) as unknown as SharedChatData;

describe('SharedChatPage: missing items', () => {
  it.each([
    ['a refusal of an ontology without data', { businessOnly: true, cannotAnswer: refusal }],
    ['a refusal', { cannotAnswer: refusal, dataGaps: [{ ...item, kind: 'attribute' }] }],
    ['a partial answer', { partialGaps: [{ ...item, kind: 'attribute', leftOut: 'filter' }] }],
  ])('shows those of %s, with no link and no record', async (_name, metadata) => {
    vi.mocked(api.getSharedChat).mockResolvedValue(shared(metadata));
    render(<SharedChatPage />);
    const card = await screen.findByTestId('missing-items');
    expect(card).toHaveTextContent('Supplier · Risk level');
    expect(card).toHaveTextContent('How exposed we are if this supplier fails');
    expect(within(card).queryByRole('link')).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent(/added to data gaps/i);
  });

  it('shows none in a chat shared before the card', async () => {
    vi.mocked(api.getSharedChat).mockResolvedValue(shared({ cannotAnswer: refusal }));
    render(<SharedChatPage />);
    expect(await screen.findByText('There is no data for this yet.')).toBeInTheDocument();
    expect(screen.queryByTestId('missing-items')).not.toBeInTheDocument();
  });
});
