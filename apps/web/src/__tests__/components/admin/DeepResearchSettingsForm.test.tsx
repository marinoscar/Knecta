import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import {
  DeepResearchSettingsForm,
  INVESTIGATION_LIMITS,
  RESEARCH_DEFAULTS,
  RESEARCH_LIMITS,
  limitError,
} from '../../../components/admin/DeepResearchSettingsForm';
import type { ResearchSettings } from '../../../types';

// Stored settings with the one-pass mode chosen: the default is the loop (`tools`, #970).
const settings: ResearchSettings = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
  investigation: { mode: 'pipeline', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 10, probeRowCap: 100 },
};

describe('DeepResearchSettingsForm (DRD.1)', () => {
  const onSave = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });

  function renderForm(props: { settings?: ResearchSettings; disabled?: boolean } = {}) {
    return render(
      <DeepResearchSettingsForm settings={'settings' in props ? props.settings : settings} onSave={onSave} disabled={props.disabled} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
  }

  it('shows the stored settings and explains the feature', () => {
    renderForm({ settings: { ...settings, maxQueries: 30, budgetUsd: 1.5 } });
    expect(screen.getByLabelText('Most sub-questions')).toHaveValue(8);
    expect(screen.getByLabelText('Most queries')).toHaveValue(30);
    expect(screen.getByLabelText('Most model calls')).toHaveValue(40);
    expect(screen.getByLabelText('Most concept look-ups')).toHaveValue(15);
    expect(screen.getByLabelText('Most time (seconds)')).toHaveValue(300);
    expect(screen.getByLabelText('Sub-questions at once')).toHaveValue(3);
    expect(screen.getByLabelText('Spend limit per question (USD)')).toHaveValue(1.5);
    expect(screen.getByLabelText('Most rows per step')).toHaveValue(10000);
    expect(screen.getByText(/writes a report with the evidence/)).toBeInTheDocument();
    expect(screen.getByText(/choose Standard or Deep research for each question/)).toBeInTheDocument();
    expect(screen.getByText(/tried on a set of field questions/)).toBeInTheDocument();
    expect(screen.getByText(/not yet measured by a benchmark/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('uses the API defaults when the block is missing', () => {
    renderForm({ settings: undefined });
    expect(screen.getByLabelText('Most sub-questions')).toHaveValue(RESEARCH_DEFAULTS.maxSubQuestions);
  });

  it('saves the whole research block', async () => {
    const user = userEvent.setup();
    renderForm();
    const field = screen.getByLabelText('Most queries');
    await user.clear(field);
    await user.type(field, '40');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const payload = onSave.mock.calls[0][0];
    expect(payload).toEqual({ ...settings, maxQueries: 40 });
    expect(Object.keys(payload).sort()).toEqual(Object.keys(RESEARCH_DEFAULTS).sort());
  });

  it('has no on/off switch for the mode, and drops a leftover "enabled" of older settings on save (#540)', async () => {
    const user = userEvent.setup();
    renderForm({ settings: { ...settings, enabled: false } as ResearchSettings });
    // The one switch is the investigation's (#858)
    expect(screen.getAllByRole('checkbox')).toEqual([screen.getByLabelText('Let the agent search again and probe')]);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    const field = screen.getByLabelText('Most queries');
    await user.clear(field);
    await user.type(field, '40');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ ...settings, maxQueries: 40 }));
  });

  it('saves a decimal spend limit', async () => {
    const user = userEvent.setup();
    renderForm();
    const field = screen.getByLabelText('Spend limit per question (USD)');
    await user.clear(field);
    await user.type(field, '0.5');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ ...settings, budgetUsd: 0.5 }));
  });

  it.each([
    ['Most sub-questions', '21', 'A whole number from 1 to 20'],
    ['Most queries', '0', 'A whole number from 1 to 100'],
    ['Most model calls', '4', 'A whole number from 5 to 200'],
    ['Most concept look-ups', '51', 'A whole number from 0 to 50'],
    ['Most time (seconds)', '29', 'A whole number from 30 to 1800'],
    ['Sub-questions at once', '2.5', 'A whole number from 1 to 8'],
    ['Spend limit per question (USD)', '0.01', 'An amount from 0.05 to 100'],
    ['Most rows per step', '50001', 'A whole number from 100 to 50000'],
  ])('refuses %s = %s and shows the range', async (label, value, message) => {
    const user = userEvent.setup();
    renderForm();
    const field = screen.getByLabelText(label);
    await user.clear(field);
    await user.type(field, value);
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('refuses an empty limit', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.clear(screen.getByLabelText('Most model calls'));
    expect(screen.getByText('A whole number from 5 to 200')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('shows each range under its field', () => {
    renderForm();
    expect(screen.getByText(/\(1 to 20\)/)).toBeInTheDocument();
    expect(screen.getByText(/\(0\.05 to 100\)/)).toBeInTheDocument();
  });

  it('matches the API schema ranges', () => {
    const ranges = Object.fromEntries(RESEARCH_LIMITS.map((l) => [l.key, [l.min, l.max, l.integer]]));
    expect(ranges).toEqual({
      maxSubQuestions: [1, 20, true],
      maxQueries: [1, 100, true],
      maxLlmCalls: [5, 200, true],
      maxConceptToolCalls: [0, 50, true],
      maxDurationSeconds: [30, 1800, true],
      maxParallel: [1, 8, true],
      budgetUsd: [0.05, 100, false],
      intermediateRowCap: [100, 50000, true],
    });
    const budget = RESEARCH_LIMITS.find((l) => l.key === 'budgetUsd')!;
    expect(limitError(budget, '0.05')).toBeNull();
    expect(limitError(budget, '100')).toBeNull();
    expect(limitError(budget, 'abc')).toBe('An amount from 0.05 to 100');
  });

  it('investigation (#858): a stored one-pass mode shows the switch off, and it is saved with the block', async () => {
    const user = userEvent.setup();
    renderForm();
    const toggle = screen.getByLabelText('Let the agent search again and probe');
    expect(toggle).not.toBeChecked();
    expect(screen.getByLabelText('Most steps per sub-question')).toHaveValue(24);
    expect(screen.getByLabelText('Most probes per sub-question')).toHaveValue(10);
    const rows = screen.getByLabelText('Most rows per probe');
    expect(rows).toHaveValue(100);
    await user.click(toggle);
    await user.clear(rows);
    await user.type(rows, '50');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({ ...settings, investigation: { ...settings.investigation, mode: 'tools', probeRowCap: 50 } }),
    );
  });

  it('investigation (#970): on by default when nothing is stored, and switching it off saves the one-pass mode', async () => {
    const user = userEvent.setup();
    expect(RESEARCH_DEFAULTS.investigation).toEqual({ mode: 'tools', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 10, probeRowCap: 100 });
    renderForm({ settings: undefined });
    const toggle = screen.getByLabelText('Let the agent search again and probe');
    expect(toggle).toBeChecked();
    expect(screen.queryByText(/experimental/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ ...RESEARCH_DEFAULTS, investigation: { ...RESEARCH_DEFAULTS.investigation, mode: 'pipeline' } }));
  });

  it('investigation (#970): on when an older API sends no investigation block, on when tools is stored', () => {
    const { unmount } = renderForm({ settings: { ...settings, investigation: undefined } });
    expect(screen.getByLabelText('Let the agent search again and probe')).toBeChecked();
    unmount();
    renderForm({ settings: { ...settings, investigation: { ...settings.investigation!, mode: 'tools' } } });
    expect(screen.getByLabelText('Let the agent search again and probe')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('investigation (#859): says what it does, what it costs and that the AI model sees the rows', () => {
    renderForm();
    const help = screen.getByLabelText('Let the agent search again and probe').getAttribute('aria-describedby')!;
    const text = document.getElementById(help)!.textContent!;
    expect(text).toContain('Off, each sub-question is answered in one pass.');
    expect(text).toContain('search the ontology again and look at small samples of the data (probes)');
    expect(text).toContain('uses more model calls and more queries, within the limits of the run');
    expect(text).toContain('at most the number of rows set here, and the AI model sees those rows');
    expect(text).toContain('read-only and join only on declared relationships');
  });

  it('investigation (#858): the defaults when the API does not send it, and the ranges of the API', async () => {
    const user = userEvent.setup();
    renderForm({ settings: { ...settings, investigation: undefined } });
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(INVESTIGATION_LIMITS.map((l) => [l.key, l.min, l.max])).toEqual([
      ['maxToolCallsPerSubQuestion', 4, 60],
      ['maxProbesPerSubQuestion', 0, 30],
      ['probeRowCap', 10, 500],
    ]);
    const probes = screen.getByLabelText('Most probes per sub-question');
    await user.clear(probes);
    await user.type(probes, '31');
    expect(screen.getByText('A whole number from 0 to 30')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('is read-only without write permission', () => {
    renderForm({ disabled: true });
    for (const limit of [...RESEARCH_LIMITS, ...INVESTIGATION_LIMITS]) expect(screen.getByLabelText(limit.label)).toBeDisabled();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });
});
