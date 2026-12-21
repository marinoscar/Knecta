import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { AgentInsightsPanel } from '../../../components/data-agent/AgentInsightsPanel';
import { RequirementsSection } from '../../../components/data-agent/RequirementsSection';
import type { DataChatMessage, RequirementsCheck } from '../../../types';

vi.mock('../../../hooks/useElapsedTimer', () => ({
  useElapsedTimer: vi.fn(() => '--'),
}));

function makeMessage(requirements?: RequirementsCheck): DataChatMessage {
  return {
    id: 'msg-1',
    chatId: 'chat-1',
    role: 'assistant',
    content: 'Answer',
    status: 'complete',
    createdAt: new Date().toISOString(),
    metadata: { durationMs: 1000, ...(requirements ? { requirements } : {}) },
  };
}

const REQUIREMENTS: RequirementsCheck = {
  extracted: 4,
  dropped: 0,
  sentBack: false,
  checked: [
    { kind: 'year', phrase: 'in 2023', value: '2023', outcome: 'met' },
    { kind: 'top_n', phrase: 'top 5 customers', value: '5', outcome: 'unmet' },
    { kind: 'ratio', phrase: 'as a share of total', outcome: 'inconclusive' },
    { kind: 'output', phrase: 'with their region', value: null, outcome: 'not_checked' },
  ],
};

function renderPanel(message: DataChatMessage) {
  return render(<AgentInsightsPanel messages={[message]} streamEvents={[]} isStreaming={false} onClose={() => {}} />);
}

describe('Requirements in the insights panel', () => {
  it('renders nothing when the message has no requirements', () => {
    renderPanel(makeMessage());
    expect(screen.queryByTestId('requirements-section')).not.toBeInTheDocument();
    expect(screen.queryByText('Requirements')).not.toBeInTheDocument();
  });

  it('renders the section when the message has requirements', () => {
    renderPanel(makeMessage(REQUIREMENTS));
    const section = screen.getByTestId('requirements-section');
    expect(within(section).getByText('Requirements')).toBeInTheDocument();
    expect(within(section).getAllByTestId('requirement-item')).toHaveLength(4);
  });
});

describe('RequirementsSection', () => {
  it('shows each phrase with its kind and an outcome chip', () => {
    render(<RequirementsSection requirements={REQUIREMENTS} />);
    const items = screen.getAllByTestId('requirement-item');

    expect(within(items[0]).getByText('in 2023')).toBeInTheDocument();
    expect(within(items[0]).getByText('Year · 2023')).toBeInTheDocument();
    const met = within(items[0]).getByText('Met').closest('[data-status]');
    expect(met).toHaveAttribute('data-status', 'completed');
    expect(met?.className).toMatch(/colorSuccess/);

    expect(within(items[1]).getByText('top 5 customers')).toBeInTheDocument();
    const unmet = within(items[1]).getByText('Unmet').closest('[data-status]');
    expect(unmet).toHaveAttribute('data-status', 'partial');
    expect(unmet?.className).toMatch(/colorWarning/);

    const inconclusive = within(items[2]).getByText('Inconclusive').closest('[data-status]');
    expect(inconclusive?.className).toMatch(/colorDefault/);
    const notChecked = within(items[3]).getByText('Not checked').closest('[data-status]');
    expect(notChecked?.className).toMatch(/colorDefault/);
    expect(within(items[3]).getByText('Output')).toBeInTheDocument();
  });

  it('says when an unmet requirement sent the SQL back', () => {
    render(<RequirementsSection requirements={{ ...REQUIREMENTS, sentBack: true }} />);
    expect(screen.getByText('Sent back once to fix a missed requirement')).toBeInTheDocument();
  });

  it('omits the sent-back and dropped lines when they do not apply', () => {
    render(<RequirementsSection requirements={REQUIREMENTS} />);
    expect(screen.queryByText(/Sent back once/)).not.toBeInTheDocument();
    expect(screen.queryByText(/dropped/)).not.toBeInTheDocument();
  });

  it('counts dropped requirements', () => {
    render(<RequirementsSection requirements={{ ...REQUIREMENTS, dropped: 2 }} />);
    expect(screen.getByText('2 dropped (not stated in the question)')).toBeInTheDocument();
  });

  it('says so when no requirements were checked', () => {
    render(<RequirementsSection requirements={{ extracted: 0, dropped: 0, checked: [], sentBack: false }} />);
    expect(screen.getByText('No explicit requirements found in the question.')).toBeInTheDocument();
  });
});
