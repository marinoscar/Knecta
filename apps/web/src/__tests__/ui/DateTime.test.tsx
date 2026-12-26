import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DateTime, RelativeTime, TimeZoneNote, setPreferredTimeZone } from '../../ui';
import { mockViewportWidth } from '../utils/viewport';

const NOW = new Date('2026-12-26T18:14:00Z');
const FIVE_MIN_AGO = '2026-12-26T18:09:00Z';
const AT = '2026-12-26T15:14:07Z';

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const hidden = (value: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  setPreferredTimeZone('America/Mexico_City');
});

afterEach(() => {
  delete (document as { hidden?: boolean }).hidden;
  setPreferredTimeZone(null);
  vi.useRealTimers();
});

const tooltip = () => screen.queryByRole('tooltip');
/** The tooltip leaves after its exit transition, which starts once the close is rendered. */
const gone = async () => {
  await advance(0);
  await advance(2_000);
  expect(tooltip()).toBeNull();
};

describe('RelativeTime', () => {
  it('renders a <time> with the instant and the relative text', () => {
    render(<RelativeTime value={FIVE_MIN_AGO} prefix="Updated" />);
    const time = screen.getByText('Updated 5 min ago');
    expect(time.tagName).toBe('TIME');
    expect(time).toHaveAttribute('datetime', '2026-12-26T18:09:00.000Z');
    expect(time).toHaveAttribute('tabindex', '0');
    expect(time).not.toHaveAttribute('title');
  });

  it('refreshes each minute from one timer', async () => {
    const view = render(
      <>
        <RelativeTime value={FIVE_MIN_AGO} />
        <RelativeTime value={AT} />
      </>,
    );
    expect(vi.getTimerCount()).toBe(1);
    await advance(60_000);
    expect(screen.getByText('6 min ago')).toBeInTheDocument();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops while the tab is hidden and catches up when it is shown', async () => {
    render(<RelativeTime value={FIVE_MIN_AGO} />);
    hidden(true);
    expect(vi.getTimerCount()).toBe(0);
    await advance(10 * 60_000);
    expect(screen.getByText('5 min ago')).toBeInTheDocument();
    hidden(false);
    expect(screen.getByText('15 min ago')).toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(1);
  });

  it('follows a zone change', () => {
    render(<RelativeTime value="2026-12-20T15:14:00Z" />);
    expect(screen.getByText('Dec 20, 09:14')).toBeInTheDocument();
    act(() => setPreferredTimeZone('Asia/Kolkata'));
    expect(screen.getByText('Dec 20, 20:44')).toBeInTheDocument();
  });

  it('shows local and UTC time on hover', async () => {
    render(<RelativeTime value={AT} />);
    const time = screen.getByText('2 h ago');
    fireEvent.mouseOver(time);
    await advance(200);
    expect(tooltip()).toHaveTextContent('Dec 26, 2026, 09:14Dec 26, 2026, 15:14 UTC');
    expect(time).toHaveAttribute('aria-describedby', tooltip()!.id);
    expect(time).not.toHaveAttribute('aria-label');
    fireEvent.mouseLeave(time);
    await gone();
  });

  it('shows it on focus and closes it with Escape and on blur', async () => {
    render(<RelativeTime value={AT} />);
    const time = screen.getByText('2 h ago');
    act(() => time.focus());
    expect(tooltip()).toHaveTextContent('15:14 UTC');
    fireEvent.keyDown(time, { key: 'Escape' });
    await gone();
    act(() => time.blur());
    act(() => time.focus());
    expect(tooltip()).not.toBeNull();
    act(() => time.blur());
    await gone();
  });

  it('keeps it open for four seconds after a tap', async () => {
    render(<RelativeTime value={AT} />);
    const time = screen.getByText('2 h ago');
    fireEvent.touchStart(time);
    fireEvent.touchEnd(time);
    fireEvent.click(time);
    await advance(3_900);
    expect(tooltip()).toHaveTextContent('15:14 UTC');
    await advance(100);
    await gone();
  });

  it('is plain text with a title inside a link or a button', async () => {
    render(
      <button type="button">
        <RelativeTime value={AT} interactive={false} />
      </button>,
    );
    const time = screen.getByText('2 h ago');
    expect(time).not.toHaveAttribute('tabindex');
    expect(time).toHaveAttribute('title', 'Dec 26, 2026, 09:14\nDec 26, 2026, 15:14 UTC');
    fireEvent.mouseOver(time);
    fireEvent.click(time);
    await advance(200);
    expect(tooltip()).toBeNull();
  });

  it('renders n/a without a tooltip for no value', () => {
    const { container } = render(<RelativeTime value={null} />);
    expect(container).toHaveTextContent('n/a');
    expect(container.querySelector('time')).toBeNull();
  });
});

describe('DateTime', () => {
  it.each([
    ['dateTime', 'Dec 26, 2026, 09:14'],
    ['date', 'Dec 26, 2026'],
    ['time', '09:14'],
    ['dayTime', 'today 09:14'],
  ] as const)('formats as %s', (format, expected) => {
    render(<DateTime value={AT} format={format} />);
    expect(screen.getByText(expected)).toHaveAttribute('datetime', '2026-12-26T15:14:07.000Z');
  });

  it('follows a zone change and midnight', async () => {
    render(<DateTime value={AT} format="dayTime" />);
    act(() => setPreferredTimeZone('Europe/Madrid'));
    expect(screen.getByText('today 16:14')).toBeInTheDocument();
    await advance(6 * 3_600_000);
    expect(screen.getByText('yesterday 16:14')).toBeInTheDocument();
  });

  it('renders n/a for an invalid value', () => {
    const { container } = render(<DateTime value="nonsense" />);
    expect(container).toHaveTextContent('n/a');
    expect(container.querySelector('time')).toBeNull();
  });
});

describe('TimeZoneNote', () => {
  const renderNote = () =>
    render(
      <MemoryRouter>
        <TimeZoneNote />
      </MemoryRouter>,
    );

  it('names the saved zone and links to the profile', () => {
    mockViewportWidth(1280);
    const { container } = renderNote();
    expect(container).toHaveTextContent(
      'Times are shown in your time zone, America/Mexico_City (UTC\u22126), and stored in UTC. Point at a time to see it in UTC.',
    );
    expect(screen.getByRole('link', { name: 'Change time zone' })).toHaveAttribute('href', '/settings/profile');
  });

  it('says it is the browser zone without a saved one, and "Tap" on a phone', () => {
    mockViewportWidth(390);
    const { container } = renderNote();
    act(() => setPreferredTimeZone(null));
    expect(container).toHaveTextContent("your browser's time zone");
    expect(container).toHaveTextContent('Tap a time to see it in UTC.');
  });
});
