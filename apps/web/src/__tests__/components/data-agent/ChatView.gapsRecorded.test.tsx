/** A missing item was "added to data gaps" only while question usage is recorded, never in a benchmark trial chat (#1235). */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { ChatView } from '../../../components/data-agent/ChatView';
import type { DataChat, DataChatMessage } from '../../../types';
import { render } from '../../utils/test-utils';

vi.mock('../../../components/data-agent/ChatMessage', () => ({
  ChatMessage: ({ gapsRecorded }: { gapsRecorded?: boolean }) => <div data-testid="message">{String(gapsRecorded)}</div>,
}));

const chat = { id: 'c-1', name: 'Contracts', ontologyId: 'o-1', ownerId: 'u-1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' } as DataChat;
const answer = { id: 'a-1', chatId: 'c-1', role: 'assistant', content: 'None.', status: 'complete', createdAt: '', metadata: {} } as DataChatMessage;

describe('ChatView: gaps recorded', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it.each([
    [undefined, {}, 'false'],
    [true, {}, 'true'],
    [true, { benchmarkId: 'b-1' }, 'false'],
  ])('usageRecorded=%s on %o', (usageRecorded, over, expected) => {
    render(
      <ChatView
        chat={{ ...chat, ...over }} messages={[answer]} streamEvents={[]} isStreaming={false} insightsPanelOpen={false} usageRecorded={usageRecorded}
        onRename={vi.fn()} onDelete={vi.fn()} onToggleInsightsPanel={vi.fn()}
      />,
    );
    expect(screen.getByTestId('message')).toHaveTextContent(expected);
  });
});
