/** #819: the words for work the API ended because nothing was running it any more. */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from './test-utils';
import { leftBehindText } from '../../utils/leftBehind';
import { ChatView } from '../../components/data-agent/ChatView';
import { RunReportView } from '../../components/semantic-models/runs/RunReportView';
import { run, WARNINGS_REPORT } from '../../components/semantic-models/runs/__tests__/fixtures';
import type { DataChat, DataChatMessage } from '../../types';

vi.mock('../../components/data-agent/ChatMessage', () => ({
  ChatMessage: () => <div data-testid="message" />,
}));

const INTERRUPTED = 'Knecta restarted while this was running. Nothing is lost; try again.';
const ABANDONED = 'This was asked for but never started. Nothing is lost; try again.';

describe('leftBehindText', () => {
  it.each([
    ['interrupted', INTERRUPTED],
    ['abandoned', ABANDONED],
  ])('has a sentence for %s', (code, sentence) => {
    expect(leftBehindText(code)).toBe(sentence);
  });

  it.each([undefined, null, 'completed', 'failed', 'The warehouse did not answer'])('has none for %s', (code) => {
    expect(leftBehindText(code)).toBeNull();
  });
});

describe('ChatView', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  const chat: DataChat = { id: 'chat-1', name: 'Ventas', ontologyId: 'ont-1', ownerId: 'user-1', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
  const answer = (error: string): DataChatMessage => ({
    id: 'a-1',
    chatId: 'chat-1',
    role: 'assistant',
    content: '',
    status: 'failed',
    createdAt: '2026-12-01T00:00:00Z',
    metadata: { error, activity: [{ phase: 'router', kind: 'context_read', detail: { followUp: true }, atMs: 100 }] },
  });
  const show = (error: string) =>
    render(
      <ChatView
        chat={chat}
        messages={[answer(error)]}
        streamEvents={[]}
        isStreaming={false}
        insightsPanelOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
        onShare={vi.fn()}
        onOpenPreferences={vi.fn()}
      />,
    );

  it.each([
    ['interrupted', INTERRUPTED],
    ['abandoned', ABANDONED],
  ])('says in words why an answer ended as %s', (code, sentence) => {
    show(code);
    // In the line and in its announcement; the bare code nowhere
    expect(screen.getAllByText(sentence, { exact: false }).length).toBeGreaterThan(0);
    expect(document.body).not.toHaveTextContent(code);
  });

  it('keeps any other error as it is', () => {
    show('The warehouse did not answer');
    expect(screen.getAllByText('The warehouse did not answer', { exact: false }).length).toBeGreaterThan(0);
  });
});

describe('RunReportView', () => {
  it.each([
    ['interrupted', 'This run was interrupted', INTERRUPTED],
    ['abandoned', 'This run never started', ABANDONED],
  ] as const)('shows a run ended as %s without a report of figures', (outcome, title, sentence) => {
    render(<RunReportView run={run({ status: 'failed', report: { ...WARNINGS_REPORT, outcome } })} modelId={null} isLatest={false} />);
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Review these first' })).not.toBeInTheDocument();
  });
});
