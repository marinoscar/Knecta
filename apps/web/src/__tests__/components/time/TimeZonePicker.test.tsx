// The zone picker (#1153): the list, its cap, UTC and the keyboard.
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/react';

import { MAX_ZONE_ROWS, TimeZonePicker } from '../../../components/time/TimeZonePicker';
import { listTimeZones } from '../../../ui';
import { render, screen, within } from '../../utils/test-utils';

const NOW = new Date('2026-12-26T18:14:00Z');
const onChange = vi.fn();

function Harness({ initial = 'America/Mexico_City', disabled = false }: { initial?: string; disabled?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <TimeZonePicker
      value={value}
      disabled={disabled}
      onChange={(zone) => {
        onChange(zone);
        setValue(zone);
      }}
    />
  );
}

const field = () => screen.getByRole('combobox', { name: 'Search a city or a zone' });
const options = () => within(screen.getByRole('listbox', { name: 'Time zones' })).getAllByRole('option');
const zoneNames = () => options().map((option) => option.textContent!.split('UTC\u2212')[0].split('UTC+')[0]);
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const press = (key: string) => fireEvent.keyDown(field(), { key });
const activeId = () => field().getAttribute('aria-activedescendant')!;
const active = () => document.getElementById(activeId())!;
const activeZone = () => activeId().slice(activeId().indexOf('-') + 1);
const isUtc = (option: HTMLElement) => option.textContent!.startsWith('UTCUTC+0');

beforeAll(() => vi.stubEnv('TZ', 'America/Mexico_City'));
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  onChange.mockClear();
});
afterEach(() => vi.useRealTimers());

describe('TimeZonePicker list', () => {
  it('lists the chosen zone first, with its offset and time now', () => {
    render(<Harness />);
    const [first] = options();
    expect(first).toHaveTextContent('America/Mexico_City');
    expect(first).toHaveTextContent('UTC\u22126 \u00b7 now 12:14');
    expect(first).toHaveAttribute('aria-selected', 'true');
  });

  it('shows at most 50 rows besides UTC and says how many more match', () => {
    render(<Harness />);
    const all = listTimeZones().filter((zone) => zone !== 'UTC').length;
    expect(MAX_ZONE_ROWS).toBe(50);
    expect(options()).toHaveLength(MAX_ZONE_ROWS + 1);
    expect(screen.getByText(`${all - MAX_ZONE_ROWS} more match`)).toBeInTheDocument();
  });

  it('says nothing about more when every match is shown', () => {
    render(<Harness />);
    type('argentina');
    expect(options().length).toBeGreaterThan(2);
    expect(screen.queryByText(/more match/)).toBeNull();
  });

  it.each([
    ['', 'America/Mexico_City'],
    ['tokyo', 'America/Mexico_City'],
    ['no such place', 'America/Mexico_City'],
    ['', 'UTC'],
  ])('keeps UTC last and listed once (search "%s", chosen %s)', (query, initial) => {
    render(<Harness initial={initial} />);
    type(query);
    const rows = options();
    expect(isUtc(rows[rows.length - 1])).toBe(true);
    expect(rows.filter(isUtc)).toHaveLength(1);
  });

  it('searches without regard to case or underscores', () => {
    render(<Harness />);
    type('NEW york');
    expect(zoneNames()).toEqual(['America/New_York', 'UTC']);
  });

  it('says when no zone matches', () => {
    render(<Harness />);
    type('no such place');
    expect(screen.getByText('No zone matches your search.')).toBeInTheDocument();
    expect(options()).toHaveLength(1);
  });

  it('does not say that nothing matches when UTC does', () => {
    render(<Harness />);
    type('utc');
    expect(screen.queryByText('No zone matches your search.')).toBeNull();
    expect(options().filter(isUtc)).toHaveLength(1);
  });

  it('keeps a saved name the browser lists under another one', () => {
    render(<Harness initial="Asia/Kolkata" />);
    expect(options()[0]).toHaveTextContent('Asia/Kolkata');
    expect(options()[0]).toHaveAttribute('aria-selected', 'true');
  });

  it('chooses a zone on click and lists it first', () => {
    render(<Harness />);
    type('tokyo');
    fireEvent.click(screen.getByRole('option', { name: /Asia\/Tokyo/ }));
    expect(onChange).toHaveBeenCalledWith('Asia/Tokyo');
    type('');
    expect(options()[0]).toHaveTextContent('Asia/Tokyo');
  });

  it('chooses nothing while disabled', () => {
    render(<Harness disabled />);
    expect(field()).toBeDisabled();
    fireEvent.click(options()[1]);
    expect(onChange).not.toHaveBeenCalled();
    expect(options()[1]).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('TimeZonePicker keyboard', () => {
  it('moves with the arrows, stopping at both ends, and chooses with Enter', () => {
    render(<Harness />);
    type('argentina');
    const names = zoneNames();
    expect(activeZone()).toBe(names[0]);
    press('ArrowUp');
    expect(activeZone()).toBe(names[0]);
    press('ArrowDown');
    press('ArrowDown');
    expect(activeZone()).toBe(names[2]);
    press('ArrowUp');
    expect(activeZone()).toBe(names[1]);
    expect(onChange).not.toHaveBeenCalled();
    press('Enter');
    expect(onChange).toHaveBeenCalledWith(names[1]);
    expect(active()).toHaveAttribute('aria-selected', 'true');
  });

  it('reaches UTC at the end and chooses it', () => {
    render(<Harness />);
    type('tokyo');
    press('ArrowDown');
    press('ArrowDown');
    expect(activeZone()).toBe('UTC');
    press('Enter');
    expect(onChange).toHaveBeenCalledWith('UTC');
  });

  it('clears the search with Escape and keeps the key from a dialog around it', () => {
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <Harness />
      </div>,
    );
    type('tokyo');
    press('Escape');
    expect(field()).toHaveValue('');
    expect(outer).not.toHaveBeenCalled();
    press('Escape');
    expect(outer).toHaveBeenCalledTimes(1);
  });
});
