/** #1349: the query history settings of the system: only what changed is saved. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import { SemanticModelSettingsForm } from '../../../components/admin/SemanticModelSettingsForm';

describe('SemanticModelSettingsForm: query history', () => {
  const onSave = vi.fn();
  const user = userEvent.setup({ delay: null });
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const show = (evidence?: object) =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} evidence={evidence} onSave={onSave} />, { wrapperOptions: { user: mockAdminUser } });
  const allow = () => screen.getByLabelText('Allow query history');
  const days = () => screen.getByLabelText('Days a connection starts with');
  const most = () => screen.getByLabelText('Most queries read per connection');
  const button = () => screen.getByRole('button', { name: 'Save Changes' });
  const type = async (field: HTMLElement, value: string) => {
    await user.clear(field);
    await user.type(field, value);
  };
  const saved = async (changes: object) => {
    await user.click(button());
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(changes));
  };

  it('is off by default, with its fields closed', () => {
    show();
    expect(allow()).not.toBeChecked();
    expect(days()).toHaveValue(90);
    expect(days()).toBeDisabled();
    expect(most()).toHaveValue(50000);
    expect(most()).toBeDisabled();
    expect(button()).toBeDisabled();
  });

  it('saves only the switch, then only the key that changed', async () => {
    show();
    await user.click(allow());
    await saved({ evidence: { queryHistory: { enabled: true } } });
  });

  it('saves only the keys that changed of a stored block', async () => {
    show({ queryHistory: { enabled: true, defaultDays: 30, maxStatements: 2000 } });
    expect(days()).toHaveValue(30);
    await type(most(), '3000');
    await saved({ evidence: { queryHistory: { maxStatements: 3000 } } });
  });

  it('refuses values out of range, and lets a switch that closes the field drop them', async () => {
    show({ queryHistory: { enabled: true } });
    await type(days(), '6');
    expect(screen.getByText('A whole number from 7 to 365')).toBeInTheDocument();
    expect(button()).toBeDisabled();
    await type(most(), '999');
    expect(screen.getByText('A whole number from 1000 to 500000')).toBeInTheDocument();

    await user.click(allow());
    expect(days()).toHaveValue(90);
    expect(most()).toHaveValue(50000);
    await saved({ evidence: { queryHistory: { enabled: false } } });
  });

  it('closes with "Learn from existing SQL", which alone is saved', async () => {
    show({ queryHistory: { enabled: true } });
    await type(days(), '6');
    await user.click(screen.getByLabelText('Learn from existing SQL'));
    expect(allow()).toBeDisabled();
    expect(days()).toBeDisabled();
    await saved({ evidence: { enabled: false } });
  });
});
