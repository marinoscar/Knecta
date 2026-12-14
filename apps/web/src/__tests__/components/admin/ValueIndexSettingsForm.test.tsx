import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import { ValueIndexSettingsForm, invalidPattern } from '../../../components/admin/ValueIndexSettingsForm';

const settings = { enabled: true, maxValuesPerField: 1000, maxFieldsPerOntology: 200, denyPatterns: ['e_?mail', 'phone'] };

describe('ValueIndexSettingsForm', () => {
  const onSave = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });

  function renderForm(disabled = false) {
    return render(<ValueIndexSettingsForm settings={settings} onSave={onSave} disabled={disabled} />, {
      wrapperOptions: { user: mockAdminUser },
    });
  }

  it('shows the current settings', () => {
    renderForm();
    expect(screen.getByLabelText('Index column values')).toBeChecked();
    expect(screen.getByLabelText('Most values per field')).toHaveValue(1000);
    expect(screen.getByLabelText('Most fields per ontology')).toHaveValue(200);
    expect(screen.getByLabelText('Never index fields whose name matches')).toHaveValue('e_?mail\nphone');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('saves changed limits', async () => {
    const user = userEvent.setup();
    renderForm();
    const field = screen.getByLabelText('Most values per field');
    await user.clear(field);
    await user.type(field, '500');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({ ...settings, maxValuesPerField: 500 }),
    );
  });

  it('asks before switching off, because that deletes the stored values', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByLabelText('Index column values'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Every stored column value of every ontology is deleted/)).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Switch off and delete' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ ...settings, enabled: false }));
  });

  it('does not save when the switch-off is cancelled', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByLabelText('Index column values'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('refuses an invalid pattern', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.type(screen.getByLabelText('Never index fields whose name matches'), '\n(unclosed');
    expect(screen.getByText('Not a valid regular expression: (unclosed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(invalidPattern(['ok', '[x'])).toBe('[x');
  });

  it('is read-only without write permission', () => {
    renderForm(true);
    expect(screen.getByLabelText('Index column values')).toBeDisabled();
  });
});
