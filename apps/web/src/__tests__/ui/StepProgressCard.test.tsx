import { describe, it, expect } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import { render } from '../utils/test-utils';
import { ConnectionNotice, StepProgressCard, setPreferredTimeZone, type StepProgressCardProps } from '../../ui';

const AT = new Date(2026, 11, 25, 10, 48, 12);

const show = (over: Partial<StepProgressCardProps> = {}) =>
  render(
    <StepProgressCard
      label="Ontology build"
      title="Building this ontology"
      status="Step 1 of 2"
      statusExtra={<span> · 2 min</span>}
      percent={40}
      percentLabel="Progress of the build"
      steps={[{ key: 'a', title: 'Load tables', state: 'running', stateText: 'Running' }]}
      stepsLabel="Steps of the build"
      {...over}
    />,
  );

const card = () => screen.getByRole('region', { name: 'Ontology build' });
const notice = <ConnectionNotice>This does not stop the build.</ConnectionNotice>;

describe('StepProgressCard', () => {
  it('shows no last update while there is no notice', () => {
    show({ lastUpdateAt: AT.getTime() });
    expect(card()).not.toHaveTextContent('last update at');
    expect(card()).toHaveTextContent('Step 1 of 2 · 2 min');
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it.each([
    ['a time in milliseconds', AT.getTime()],
    ['a timestamp', AT.toISOString()],
  ])('puts the notice above the title and tells the last update in place of the extra (%s)', (_name, lastUpdateAt) => {
    show({ notice, lastUpdateAt });
    const lost = within(card()).getByText('Connection lost.');
    expect(lost.compareDocumentPosition(screen.getByRole('heading', { name: 'Building this ontology' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card()).toHaveTextContent('Step 1 of 2 · last update at 10:48:12');
    expect(card()).not.toHaveTextContent('2 min');
  });

  it('tells the last update on the clock of the profile zone', () => {
    setPreferredTimeZone('Asia/Kolkata');
    show({ notice, lastUpdateAt: '2026-12-25T18:40:05Z' });
    expect(card()).toHaveTextContent('last update at 00:10:05');
    act(() => setPreferredTimeZone(null));
  });

  it.each([null, undefined, 'not a date'])('keeps the extra when the time of the last update is %s', (lastUpdateAt) => {
    show({ notice, lastUpdateAt });
    expect(card()).not.toHaveTextContent('last update at');
    expect(card()).toHaveTextContent('2 min');
  });

  it('draws a determinate bar with the number', () => {
    show();
    expect(screen.getByRole('progressbar', { name: 'Progress of the build' })).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByText('40%')).toBeInTheDocument();
  });

  it('draws an indeterminate bar for a null percentage', () => {
    show({ percent: null });
    const bar = screen.getByRole('progressbar', { name: 'Progress of the build' });
    expect(bar).toHaveClass('MuiLinearProgress-indeterminate');
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(screen.queryByText(/%$/)).not.toBeInTheDocument();
  });

  it('draws no bar when the percentage is left out', () => {
    show({ percent: undefined });
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText(/%$/)).not.toBeInTheDocument();
  });
});
