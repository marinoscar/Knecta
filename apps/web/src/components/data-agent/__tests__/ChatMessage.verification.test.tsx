import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../../../__tests__/utils/test-utils';
import { ChatMessage } from '../ChatMessage';
import { VERIFICATION_STATUS_DISPLAY, verificationMessageDisplay, verificationStatusOf } from '../verificationStatus';
import { VerificationChecks } from '../VerificationChecks';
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

  const ok = { name: 'grain', passed: true, message: 'ok', outcome: 'ok' as const };
  const notChecked = { name: 'distinct ids', passed: false, message: 'no ids in the rows', outcome: 'not_checked' as const, source: 'llm' as const };
  const notApplicable = { ...ok, outcome: 'not_applicable' as const };

  it('shows "Partly verified" for an inconclusive answer with passed and undecided checks, never as verified (#564)', () => {
    const report: Report = { status: 'inconclusive', passed: false, checks: [ok, notChecked] };
    render(<ChatMessage message={messageWith(report)} />);
    expect(screen.getByText('Partly verified')).toBeInTheDocument();
    expect(verificationMessageDisplay(report)!.color).toBe(VERIFICATION_STATUS_DISPLAY.inconclusive.color);
    expect(verificationMessageDisplay(report)!.color).not.toBe(VERIFICATION_STATUS_DISPLAY.passed.color);
  });

  it.each([
    ['nothing passed', [notChecked]],
    ['only a check that does not apply passed', [notApplicable, notChecked]],
    ['every check was decided', [ok]],
    ['an older report has no outcomes', [{ name: 'a', passed: true, message: '' }, { name: 'b', passed: false, message: '' }]],
  ])('keeps "Verification inconclusive" when %s', (_name, checks) => {
    expect(verificationMessageDisplay({ status: 'inconclusive', passed: false, checks })!.label).toBe('Verification inconclusive');
  });

  it('keeps "Verification failed" when a check failed beside undecided ones', () => {
    expect(verificationMessageDisplay({ status: 'failed', passed: false, checks: [ok, notChecked] })!.label).toBe('Verification failed');
  });

  it('lists an undecided check as "Could not check" and a finding as a finding, never with the failed icon', () => {
    render(
      <VerificationChecks
        checks={[ok, notChecked, { name: 'conformance', passed: false, message: 'adapted', outcome: 'finding' }, { name: 'old', passed: false, message: 'wrong' }]}
      />,
    );
    const row = (name: string) => screen.getByText(name).parentElement!.parentElement!;
    expect(row('distinct ids')).toHaveTextContent('Could not check');
    expect(row('conformance')).toHaveTextContent('Finding');
    for (const name of ['distinct ids', 'conformance', 'grain']) expect(row(name).querySelector('[data-testid="CancelIcon"]')).toBeNull();
    // An older check without an outcome reads from `passed`
    expect(row('old').querySelector('[data-testid="CancelIcon"]')).not.toBeNull();
  });

  it('maps stored reports without a status from passed', () => {
    expect(verificationStatusOf({ passed: true })).toBe('passed');
    expect(verificationStatusOf({ passed: false })).toBe('failed');
    expect(verificationStatusOf(undefined)).toBeNull();
  });
});
