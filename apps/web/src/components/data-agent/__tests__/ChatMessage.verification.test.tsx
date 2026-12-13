import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../../../__tests__/utils/test-utils';
import { ChatMessage } from '../ChatMessage';
import { verificationStatusOf } from '../verificationStatus';
import type { DataChatMessage } from '../../../types';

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

type Report = NonNullable<NonNullable<DataChatMessage['metadata']>['verificationReport']>;

function messageWith(report: Report): DataChatMessage {
  return {
    id: '1',
    chatId: 'chat-1',
    role: 'assistant',
    content: 'Answer',
    status: 'complete',
    createdAt: new Date().toISOString(),
    metadata: { verificationReport: report },
  } as DataChatMessage;
}

describe('ChatMessage verification status', () => {
  it.each([
    ['passed', true, 'Verified'],
    ['failed', false, 'Verification failed'],
    ['skipped', false, 'Not verified'],
    ['inconclusive', false, 'Verification inconclusive'],
  ] as const)('shows %s distinctly', (status, passed, label) => {
    render(<ChatMessage message={messageWith({ status, passed, checks: [] })} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('maps stored reports without a status from passed', () => {
    expect(verificationStatusOf({ passed: true })).toBe('passed');
    expect(verificationStatusOf({ passed: false })).toBe('failed');
    expect(verificationStatusOf(undefined)).toBeNull();
  });
});
