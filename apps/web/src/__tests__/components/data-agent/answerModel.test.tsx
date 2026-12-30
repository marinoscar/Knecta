// Which model an answer names, and where (#1394).
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
// ChatMessage imports ChartRenderer which imports @mui/x-charts
vi.mock('@mui/x-charts', () => ({
  BarChart: (props: any) => <div data-testid="bar-chart" data-height={props.height} />,
  LineChart: (props: any) => <div data-testid="line-chart" data-height={props.height} />,
  PieChart: (props: any) => <div data-testid="pie-chart" data-height={props.height} />,
  ScatterChart: (props: any) => <div data-testid="scatter-chart" data-height={props.height} />,
}));

import { render } from '../../utils/test-utils';
import { AnswerStatusRow } from '../../../components/data-agent/AnswerStatusRow';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import { ModelNoticeBanner } from '../../../components/data-agent/ModelNoticeBanner';
import { answerModelName } from '../../../components/data-agent/answerModel';
import type { DataChatMessage } from '../../../types';

const message = (metadata: DataChatMessage['metadata']): DataChatMessage => ({
  id: 'a-1',
  chatId: 'c-1',
  role: 'assistant',
  content: 'Spend is 4% over the budget.',
  status: 'complete',
  createdAt: '2026-06-10T15:00:00Z',
  metadata,
});
const answerModel = { id: 'm-opus', name: 'Claude Opus', provider: 'Anthropic' };

describe('answerModelName', () => {
  it('takes the display name, else the model of an older answer in its diagnostics, else nothing', () => {
    const diagnostics = { context: { modelsByPhase: { default: { model: 'claude-old' }, router: { model: 'small' } } } };
    expect(answerModelName({ answerModel, diagnostics })).toBe('Claude Opus');
    expect(answerModelName({ answerModel: null, diagnostics })).toBe('claude-old');
    expect(answerModelName({ diagnostics: { context: { modelsByPhase: {} } } })).toBeNull();
    expect(answerModelName({ diagnostics: { context: null } })).toBeNull();
    expect(answerModelName(undefined)).toBeNull();
  });
});

describe('the model in an answer', () => {
  it('is in the status row', () => {
    render(<AnswerStatusRow message={message({ answerModel })} />);
    expect(screen.getByTestId('answer-model')).toHaveTextContent('Answered with Claude Opus');
    // Holds its hidden words, which would else stretch the page around the thread
    expect(screen.getByTestId('answer-model')).toHaveStyle({ position: 'relative' });
  });

  it('is absent when it is not known', () => {
    render(<AnswerStatusRow message={message({})} />);
    expect(screen.queryByTestId('answer-model')).not.toBeInTheDocument();
  });

  it('is under an answer without a card, once', () => {
    render(<ChatMessage message={message({ answerModel })} />);
    expect(screen.getAllByTestId('answer-model')).toHaveLength(1);
  });
});

describe('ModelNoticeBanner', () => {
  it('names both models in a live region that is there before', () => {
    const { rerender } = render(<ModelNoticeBanner notice={null} />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    rerender(<ModelNoticeBanner notice={{ code: 'model_unavailable', from: 'Claude Opus', to: 'Claude Sonnet' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Claude Opus is no longer available to you. New questions use Claude Sonnet.');
  });
});
