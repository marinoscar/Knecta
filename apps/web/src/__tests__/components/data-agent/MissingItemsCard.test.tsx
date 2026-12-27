/** The card of missing items in a chat (#1235): from metadata only, and never on a chat stored before it. */
import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@mui/x-charts', () => ({ BarChart: () => <div />, LineChart: () => <div />, PieChart: () => <div />, ScatterChart: () => <div /> }));

import type { ComponentProps } from 'react';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import type { DataChatMessage } from '../../../types';
import { render } from '../../utils/test-utils';

const concepts = [
  { name: 'Supplier', displayName: 'Supplier', definition: 'A company approved to sell to us' },
  { name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: null },
];
const cannotAnswer = { reason: 'no_data_yet', detail: 'No data is mapped to Supplier.', missingConcepts: ['Supplier'], concepts };
const riskLevel = { kind: 'attribute', ...concepts[1] } as const;
const holds = { kind: 'relationship', name: 'Supplier.holds', displayName: 'Supplier holds Contract', definition: null } as const;
const dataGaps = [{ kind: 'concept', ...concepts[0] } as const, riskLevel];

const message = (metadata: object, over: Partial<DataChatMessage> = {}): DataChatMessage => ({
  id: 'a-1', chatId: 'c-1', role: 'assistant', content: 'There is no data for this question yet.', status: 'complete', createdAt: '2026-12-20T10:00:00Z', metadata: metadata as DataChatMessage['metadata'], ...over,
});
const show = (metadata: object, props: Partial<ComponentProps<typeof ChatMessage>> = {}, over: Partial<DataChatMessage> = {}) => render(<ChatMessage message={message(metadata, over)} {...props} />);
const card = () => screen.queryByTestId('missing-items');
/** The page without the ids React numbers. */
const html = (metadata: object, over: Partial<DataChatMessage> = {}) => {
  const { container, unmount } = show(metadata, { ontologyId: 'o-1', gapsRecorded: true }, over);
  const text = container.innerHTML.replace(/:r[0-9a-z]+:/g, ':id:');
  unmount();
  return text;
};

describe('a refusal', () => {
  it.each([
    ['of an ontology without data', { businessOnly: true, cannotAnswer }],
    ['looked at for gaps', { cannotAnswer, dataGaps }],
  ])('%s lists every item, without the definition its text already has', (_name, metadata) => {
    show(metadata, { ontologyId: 'o-1', gapsRecorded: true });
    const region = screen.getByRole('region', { name: 'What this question needs' });
    expect(within(region).getAllByRole('listitem')).toHaveLength(2);
    expect(region).not.toHaveTextContent('A company approved to sell to us');
    expect(within(region).getByText('Concept')).toBeInTheDocument();
    expect(within(region).getAllByText('No data yet')).toHaveLength(2);
    expect(within(region).getByText(/Added to data gaps/)).toBeInTheDocument();
    expect(within(region).getByRole('link', { name: 'Supplier' })).toHaveAttribute('href', '/ontologies/o-1?concept=Supplier');
    expect(within(region).getByRole('link', { name: 'See data gaps' })).toHaveAttribute('href', '/ontologies/o-1?section=gaps');
  });

  it.each([
    ['attribute', riskLevel, 'Attribute', '/ontologies/o-1?concept=Supplier&tab=attributes'],
    ['relationship', holds, 'Relationship', '/ontologies/o-1?concept=Supplier&tab=relationships'],
  ])('names the %s and opens its concept there, also when the metadata has no kind', (_kind, gap, label, href) => {
    const { kind: _left, ...item } = gap;
    const refusal = { ...cannotAnswer, concepts: [item] };
    for (const metadata of [{ cannotAnswer: refusal, dataGaps: [gap] }, { businessOnly: true, cannotAnswer: refusal }]) {
      const { unmount } = show(metadata, { ontologyId: 'o-1' });
      expect(within(card()!).getByText(label)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: gap.displayName })).toHaveAttribute('href', href);
      unmount();
    }
  });

  it('is the same under a Deep research report', () => {
    show({ mode: 'deep_research', research: {}, businessOnly: true, cannotAnswer });
    expect(card()).toBeInTheDocument();
  });
});

describe('a partial answer', () => {
  it.each([
    ['column', 'This answer does not show it.'],
    ['filter', 'This answer is not filtered by it.'],
    ['both', 'This answer does not show it, and is not filtered by it.'],
  ])('says what it leaves out (%s)', (what, words) => {
    const leftOut = what === 'both' ? { leftOut: 'filter', notShown: true } : { leftOut: what };
    show({ partialGaps: [{ ...riskLevel, definition: 'How exposed we are if this supplier fails', ...leftOut }], dataGaps: [riskLevel] }, { gapsRecorded: true });
    const region = screen.getByRole('region', { name: 'What this answer leaves out' });
    expect(region).toHaveTextContent('Supplier · Risk level');
    expect(region).toHaveTextContent('How exposed we are if this supplier fails');
    expect(region).toHaveTextContent(words);
    expect(region).toHaveTextContent('Added to data gaps');
  });
});

describe('the links and the record', () => {
  it('shows neither to someone who may not open ontologies while nothing is recorded', () => {
    show({ businessOnly: true, cannotAnswer });
    expect(card()).toBeInTheDocument();
    expect(screen.queryByText(/Added to data gaps/)).not.toBeInTheDocument();
    expect(within(card()!).queryByRole('link')).not.toBeInTheDocument();
  });

  it('does not select the answer when a link is followed', async () => {
    const onClick = vi.fn();
    show({ businessOnly: true, cannotAnswer }, { ontologyId: 'o-1', onClick });
    await userEvent.setup().click(screen.getByRole('link', { name: 'See data gaps' }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('no card', () => {
  it('leaves a chat stored before the card exactly as it was', () => {
    // The refusal kept its concepts long before the card: they changed nothing then and change nothing now.
    const stored = { cannotAnswer, caveats: ['No data is mapped to Supplier.'], followUps: [{ text: 'What is a Site?', kind: 'detail' }] };
    const { concepts: _left, ...withoutConcepts } = cannotAnswer;
    expect(html(stored)).toBe(html({ ...stored, cannotAnswer: withoutConcepts }));
    show(stored, { ontologyId: 'o-1', gapsRecorded: true });
    expect(card()).not.toBeInTheDocument();
    expect(document.body.textContent).toMatchInlineSnapshot(`"There is no data for this question yet.Limitations (1)No data is mapped to Supplier."`);
  });

  it('draws nothing, and no space, for gaps the answer does not mention', () => {
    const answered = { caveats: ['Only 2026 has data.'] };
    expect(html({ ...answered, dataGaps })).toBe(html(answered));
    expect(html({ ...answered, dataGaps: [], partialGaps: [] })).toBe(html(answered));
  });

  it.each(['failed', 'cancelled', 'generating'] as const)('draws none on an answer that is %s', (status) => {
    show({ businessOnly: true, cannotAnswer }, {}, { status });
    expect(card()).not.toBeInTheDocument();
  });
});
