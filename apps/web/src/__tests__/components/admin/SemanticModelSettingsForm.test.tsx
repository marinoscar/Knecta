import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import { SemanticModelSettingsForm, maxDomainsError } from '../../../components/admin/SemanticModelSettingsForm';
import { ADMIN_SECTIONS } from '../../../config/adminSections';

describe('maxDomainsError', () => {
  it('accepts whole numbers from 2 to 30', () => {
    for (const ok of ['2', '12', '30']) expect(maxDomainsError(ok)).toBeNull();
  });
  it('refuses everything else with the one sentence', () => {
    for (const bad of ['1', '31', '', ' ', '2.5', 'abc', '-3']) expect(maxDomainsError(bad)).toBe('A whole number from 2 to 30');
  });
});

describe('SemanticModelSettingsForm', () => {
  const onSave = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const renderForm = (props: Partial<React.ComponentProps<typeof SemanticModelSettingsForm>> = {}) =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} onSave={onSave} {...props} />, { wrapperOptions: { user: mockAdminUser } });

  it('loads the values and keeps Save disabled until something changes', () => {
    renderForm({ domains: { enabled: false, max: 8 } });
    expect(screen.getByLabelText('Suggest domains with AI')).not.toBeChecked();
    expect(screen.getByLabelText('Most domains per model')).toHaveValue(8);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('shows the defaults when the API returns none', () => {
    renderForm({ domains: undefined });
    expect(screen.getByLabelText('Suggest domains with AI')).toBeChecked();
    expect(screen.getByLabelText('Most domains per model')).toHaveValue(12);
  });

  it('saves the switch and the number', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByLabelText('Suggest domains with AI'));
    const max = screen.getByLabelText('Most domains per model');
    await user.clear(max);
    await user.type(max, '20');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ enabled: false, max: 20 }));
  });

  it('refuses a number out of range: message, no save', async () => {
    const user = userEvent.setup();
    renderForm();
    const max = screen.getByLabelText('Most domains per model');
    await user.clear(max);
    await user.type(max, '31');
    expect(screen.getByText('A whole number from 2 to 30')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('is read-only when disabled', () => {
    renderForm({ disabled: true });
    expect(screen.getByLabelText('Suggest domains with AI')).toBeDisabled();
    expect(screen.getByLabelText('Most domains per model')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });
});

describe('the Semantic models admin card', () => {
  it('is declared with the permission the API enforces and the route of its page', () => {
    const card = ADMIN_SECTIONS.flatMap((s) => s.cards).find((c) => c.title === 'Semantic models');
    expect(card).toMatchObject({ path: '/admin/settings/semantic-models', permission: 'system_settings:read' });
  });
});
