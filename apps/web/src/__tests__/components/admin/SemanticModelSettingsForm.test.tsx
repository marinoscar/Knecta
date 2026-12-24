import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import { SemanticModelSettingsForm, maxCandidatesError, maxDomainsError, sampleKeysError } from '../../../components/admin/SemanticModelSettingsForm';
import { ADMIN_SECTIONS } from '../../../config/adminSections';

describe('maxDomainsError', () => {
  it('accepts whole numbers from 2 to 30', () => {
    for (const ok of ['2', '12', '30']) expect(maxDomainsError(ok)).toBeNull();
  });
  it('refuses everything else with the one sentence', () => {
    for (const bad of ['1', '31', '', ' ', '2.5', 'abc', '-3']) expect(maxDomainsError(bad)).toBe('A whole number from 2 to 30');
  });
});

describe('sampleKeysError and maxCandidatesError', () => {
  it('accept whole numbers in the range the API takes', () => {
    for (const ok of ['100', '5000', '100000']) expect(sampleKeysError(ok)).toBeNull();
    for (const ok of ['0', '40', '200']) expect(maxCandidatesError(ok)).toBeNull();
  });
  it('refuse everything else', () => {
    for (const bad of ['99', '100001', '', '500.5']) expect(sampleKeysError(bad)).toBe('A whole number from 100 to 100000');
    for (const bad of ['-1', '201', '', '1.5']) expect(maxCandidatesError(bad)).toBe('A whole number from 0 to 200');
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
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ domains: { enabled: false, max: 20 } }));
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

describe('SemanticModelSettingsForm, relationships between connections', () => {
  const onSave = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const renderForm = (props: Partial<React.ComponentProps<typeof SemanticModelSettingsForm>> = {}) =>
    render(
      <SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} crossSource={{ enabled: true, sampleKeys: 5000, maxCandidates: 40 }} onSave={onSave} {...props} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
  const toggle = () => screen.getByLabelText('Find relationships between connections');
  const keys = () => screen.getByLabelText('Most distinct key values read per check');
  const pairs = () => screen.getByLabelText('Most pairs checked per run');
  const save = () => screen.getByRole('button', { name: 'Save Changes' });
  const fill = async (user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string) => {
    await user.clear(field);
    await user.type(field, text);
  };

  it('loads the stored values', () => {
    renderForm({ crossSource: { enabled: false, sampleKeys: 800, maxCandidates: 7 } });
    expect(toggle()).not.toBeChecked();
    expect(keys()).toHaveValue(800);
    expect(pairs()).toHaveValue(7);
    expect(save()).toBeDisabled();
  });

  it('shows the defaults when the API returns no block', () => {
    renderForm({ crossSource: undefined });
    expect(toggle()).toBeChecked();
    expect(keys()).toHaveValue(5000);
    expect(pairs()).toHaveValue(40);
    expect(save()).toBeDisabled();
  });

  it('saves only the key that changed', async () => {
    const user = userEvent.setup();
    renderForm();
    await fill(user, keys(), '2000');
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ crossSource: { sampleKeys: 2000 } }));
  });

  it('saves 0 pairs, and both blocks when both changed', async () => {
    const user = userEvent.setup();
    renderForm();
    await fill(user, pairs(), '0');
    await fill(user, screen.getByLabelText('Most domains per model'), '20');
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ domains: { enabled: true, max: 20 }, crossSource: { maxCandidates: 0 } }));
  });

  it('refuses numbers out of range: message, no save', async () => {
    const user = userEvent.setup();
    renderForm();
    await fill(user, keys(), '99');
    expect(screen.getByText('A whole number from 100 to 100000')).toBeInTheDocument();
    expect(save()).toBeDisabled();
    await fill(user, keys(), '100');
    expect(save()).toBeEnabled();
    await fill(user, pairs(), '201');
    expect(screen.getByText('A whole number from 0 to 200')).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('off: the pairs field is disabled, the key values field is not, and only the switch is saved', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(toggle());
    expect(pairs()).toBeDisabled();
    expect(keys()).toBeEnabled();
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ crossSource: { enabled: false } }));
  });

  it('switching off puts back a number of pairs out of range, so the save is not blocked', async () => {
    const user = userEvent.setup();
    renderForm();
    await fill(user, pairs(), '999');
    await user.click(toggle());
    expect(pairs()).toHaveValue(40);
    expect(save()).toBeEnabled();
  });

  it('is read-only when disabled', () => {
    renderForm({ disabled: true });
    for (const field of [toggle(), keys(), pairs(), save()]) expect(field).toBeDisabled();
  });
});

describe('the Semantic models admin card', () => {
  it('is declared with the permission the API enforces and the route of its page', () => {
    const card = ADMIN_SECTIONS.flatMap((s) => s.cards).find((c) => c.title === 'Semantic models');
    expect(card).toMatchObject({ path: '/admin/settings/semantic-models', permission: 'system_settings:read' });
  });
});
