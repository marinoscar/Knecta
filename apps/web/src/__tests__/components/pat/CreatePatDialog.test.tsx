// The Create access token dialog and its expiry preview (issue #153).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { CreatePatDialog } from '../../../components/pat/CreatePatDialog';
import { computePatExpiresAt, parsePatDuration } from '../../../components/pat/patExpiry';
import { setPreferredTimeZone } from '../../../ui';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  setPreferredTimeZone(null);
});

describe('computePatExpiresAt', () => {
  const at = (y: number, m: number, d: number, h = 9, min = 30) => new Date(Date.UTC(y, m, d, h, min));

  it('keeps the UTC time of day across a clock change of the machine, as the API does', () => {
    vi.stubEnv('TZ', 'America/New_York');
    // The stub took effect: the two ends are on different offsets.
    expect(at(2026, 9, 31).getTimezoneOffset()).not.toBe(at(2026, 10, 1).getTimezoneOffset());
    expect(computePatExpiresAt(1, 'days', at(2026, 9, 31)).toISOString()).toBe('2026-11-01T09:30:00.000Z');
    expect(computePatExpiresAt(1, 'months', at(2026, 9, 15)).toISOString()).toBe('2026-11-15T09:30:00.000Z');
  });

  it('adds minutes as elapsed time', () => {
    const now = at(2027, 0, 1, 23, 50);
    expect(computePatExpiresAt(15, 'minutes', now)).toEqual(at(2027, 0, 2, 0, 5));
  });

  it('adds days as calendar days, keeping the time of day', () => {
    expect(computePatExpiresAt(30, 'days', at(2027, 0, 15))).toEqual(at(2027, 1, 14));
  });

  it('adds months as calendar months', () => {
    expect(computePatExpiresAt(3, 'months', at(2027, 0, 15))).toEqual(at(2027, 3, 15));
    expect(computePatExpiresAt(12, 'months', at(2027, 4, 2))).toEqual(at(2028, 4, 2));
  });

  it("clamps a month step to the shorter month's last day", () => {
    expect(computePatExpiresAt(1, 'months', at(2027, 0, 31))).toEqual(at(2027, 1, 28));
    expect(computePatExpiresAt(1, 'months', at(2028, 0, 31))).toEqual(at(2028, 1, 29));
    expect(computePatExpiresAt(1, 'months', at(2027, 2, 31))).toEqual(at(2027, 3, 30));
    expect(computePatExpiresAt(13, 'months', at(2027, 11, 31))).toEqual(at(2029, 0, 31));
  });
});

describe('parsePatDuration', () => {
  it('accepts whole numbers from 1 to 999 only', () => {
    expect(parsePatDuration('1')).toBe(1);
    expect(parsePatDuration('999')).toBe(999);
    expect(parsePatDuration('0')).toBeNull();
    expect(parsePatDuration('1000')).toBeNull();
    expect(parsePatDuration('1.5')).toBeNull();
    expect(parsePatDuration('')).toBeNull();
  });
});

describe('CreatePatDialog', () => {
  it('previews the expiry on the clock of the profile zone, across its clock change', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-01T08:00:00Z')); // 10:00 in Madrid, summer time
    setPreferredTimeZone('Europe/Madrid');
    render(<CreatePatDialog open onClose={vi.fn()} onCreate={vi.fn()} onCreated={vi.fn()} />);
    expect(screen.getByTestId('pat-expiry-preview')).toHaveTextContent('Expires on Oct 31, 2026, 09:00');
  });

  const setup = (onCreate = vi.fn()) => {
    const onClose = vi.fn();
    const onCreated = vi.fn();
    render(<CreatePatDialog open onClose={onClose} onCreate={onCreate} onCreated={onCreated} />);
    return { onCreate, onClose, onCreated, dialog: screen.getByRole('dialog', { name: 'Create access token' }) };
  };

  it('defaults to 30 days and previews the expiry', () => {
    const { dialog } = setup();
    expect(within(dialog).getByRole('spinbutton', { name: 'Duration' })).toHaveValue(30);
    expect(within(dialog).getByRole('combobox', { name: 'Unit' })).toHaveTextContent('Days');
    expect(within(dialog).getByTestId('pat-expiry-preview')).toHaveTextContent(/^Expires on /);
  });

  it('updates the preview with the duration and hides it when the duration is out of range', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
    const user = userEvent.setup();
    const { dialog } = setup();
    const duration = within(dialog).getByRole('spinbutton', { name: 'Duration' });
    await user.clear(duration);
    await user.type(duration, '1');
    await user.click(within(dialog).getByRole('combobox', { name: 'Unit' }));
    await user.click(await screen.findByRole('option', { name: 'Months' }));
    expect(within(dialog).getByTestId('pat-expiry-preview').textContent).toBe('Expires on Jan 26, 2027, 12:00');
    await user.clear(duration);
    await user.type(duration, '1000');
    expect(within(dialog).queryByTestId('pat-expiry-preview')).toBeNull();
  });

  it('requires a name', async () => {
    const user = userEvent.setup();
    const { dialog, onCreate } = setup();
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }));
    expect(within(dialog).getByText('Enter a name for the token.')).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('limits the name to 100 characters', () => {
    const { dialog } = setup();
    expect(within(dialog).getByRole('textbox', { name: /name/i })).toHaveAttribute('maxlength', '100');
  });

  it('sends the trimmed name, duration and unit, then hands the result up and closes', async () => {
    const user = userEvent.setup();
    const created = { token: 'pat_x', id: 'i', name: 'Laptop', tokenPrefix: 'pat_x', expiresAt: '', createdAt: '' };
    const { dialog, onCreate, onCreated, onClose } = setup(vi.fn().mockResolvedValue(created));
    await user.type(within(dialog).getByRole('textbox', { name: /name/i }), ' Laptop ');
    const duration = within(dialog).getByRole('spinbutton', { name: 'Duration' });
    await user.clear(duration);
    await user.type(duration, '90');
    await user.click(within(dialog).getByRole('combobox', { name: 'Unit' }));
    await user.click(await screen.findByRole('option', { name: 'Minutes' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: 'Laptop', durationValue: 90, durationUnit: 'minutes' }));
    expect(onCreated).toHaveBeenCalledWith(created);
    expect(onClose).toHaveBeenCalled();
  });

  it('shows a failed create in the dialog and stays open', async () => {
    const user = userEvent.setup();
    const { dialog, onClose } = setup(vi.fn().mockRejectedValue(new Error('Validation failed')));
    await user.type(within(dialog).getByRole('textbox', { name: /name/i }), 'X');
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }));
    expect(await within(dialog).findByText('Validation failed')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
