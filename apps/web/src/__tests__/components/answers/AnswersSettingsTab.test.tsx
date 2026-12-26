// The Settings tab of Administration → Answers (ANS.9, #980). It took over the
// diagnostics settings of Agent configuration (DIAG.5/DIAG.6, #520).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import { AnswersSettingsTab, shortensHistory } from '../../../components/answers/AnswersSettingsTab';
import AgentConfigPage from '../../../pages/admin/AgentConfigPage';
import type { SystemSettings } from '../../../types';

vi.mock('../../../services/api', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../services/api')>();
  return { ...original, api: { ...original.api, get: vi.fn(), patch: vi.fn() } };
});
vi.mock('../../../services/answers', () => ({ ANSWERS_EXPORT_MAX: 10_000, exportAllAnswers: vi.fn() }));
vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));
vi.mock('../../../components/admin/AgentConfigSettings', () => ({ AgentConfigSettings: () => null }));
vi.mock('../../../components/admin/LiveActivitySettingsForm', () => ({ LiveActivitySettingsForm: () => null }));

import { exportAllAnswers } from '../../../services/answers';
import { api, ApiError } from '../../../services/api';
import { saveBlob } from '../../../utils/saveBlob';

const ALL = ['data_agent:diagnostics', 'system_settings:read', 'system_settings:write'];

const settings = (dataAgent: object | undefined, version = 1): SystemSettings =>
  ({ ui: { allowUserThemeOverride: true }, features: {}, dataAgent, updatedAt: '2026-12-20T10:30:00Z', updatedBy: { id: 'u1', email: 'maria@example.com' }, version }) as unknown as SystemSettings;
const stored = (enabled = true, retentionDays = 90, feedback = true) => ({ diagnostics: { enabled, retentionDays }, feedback: { enabled: feedback } });

async function setup(dataAgent: object | undefined = stored(), permissions = ALL) {
  vi.mocked(api.get).mockResolvedValue(settings(dataAgent));
  render(<AnswersSettingsTab />, { wrapperOptions: { user: { ...mockAdminUser, permissions } } });
  await screen.findByRole('heading', { name: 'History' });
  return userEvent.setup();
}

const answersSwitch = () => screen.getByRole('switch', { name: 'Answers for administrators' });
const feedbackSwitch = () => screen.getByRole('switch', { name: 'Feedback in chats' });
const choice = (name: string) => screen.getByRole('button', { name });
const days = () => screen.getByRole('spinbutton', { name: 'Days of history' });
const save = () => screen.getByRole('button', { name: 'Save changes' });
const saved = () => vi.mocked(api.patch).mock.calls.map((call) => call[1]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.patch).mockImplementation(async () => settings(stored(), 2) as never);
});

describe('shortensHistory', () => {
  it.each([
    [90, 30, true],
    [0, 365, true],
    [90, 180, false],
    [90, 0, false],
    [90, 90, false],
    [0, 0, false],
  ])('from %i to %i days: %s', (from, to, expected) => {
    expect(shortensHistory(from, to)).toBe(expected);
  });
});

describe('the Settings tab of Answers', () => {
  it('shows the stored values, with nothing to save', async () => {
    await setup(stored(false, 180, false));
    expect(answersSwitch()).not.toBeChecked();
    expect(feedbackSwitch()).not.toBeChecked();
    expect(choice('180 days')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/Last updated by maria@example.com/)).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Answers for administrators', 'Feedback in chats', 'History', 'Download the data', 'Always recorded',
    ]);
    expect(save()).toBeDisabled();
  });

  it.each([['no Data Agent block', undefined], ['no feedback key (an older API)', { diagnostics: { enabled: true, retentionDays: 90 } }]])(
    'falls back to on and 90 days with %s',
    async (_name, dataAgent) => {
      await setup(dataAgent);
      expect(answersSwitch()).toBeChecked();
      expect(feedbackSwitch()).toBeChecked();
      expect(choice('90 days')).toHaveAttribute('aria-pressed', 'true');
    },
  );

  it('saves only the Answers switch', async () => {
    const user = await setup();
    await user.click(answersSwitch());
    expect(screen.getByText(/Save to turn it off/)).toBeInTheDocument();
    await user.click(save());
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    expect(saved()).toEqual([{ dataAgent: { diagnostics: { enabled: false } } }]);
  });

  it('saves only the feedback switch', async () => {
    const user = await setup();
    await user.click(feedbackSwitch());
    await user.click(save());
    await waitFor(() => expect(saved()).toEqual([{ dataAgent: { feedback: { enabled: false } } }]));
  });

  it('saves a longer history without a question', async () => {
    const user = await setup();
    await user.click(choice('Keep everything'));
    await user.click(save());
    await waitFor(() => expect(saved()).toEqual([{ dataAgent: { diagnostics: { retentionDays: 0 } } }]));
  });

  it('asks before it shortens the history, and saves nothing on Cancel', async () => {
    const user = await setup(stored(true, 0));
    await user.click(choice('30 days'));
    await user.click(save());
    let dialog = await screen.findByRole('dialog', { name: 'Shorten the history to 30 days?' });
    expect(dialog).toHaveTextContent(/older than 30 days is deleted for good at the next nightly run/);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(saved()).toEqual([]);
    await user.click(save());
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten the history' }));
    await waitFor(() => expect(saved()).toEqual([{ dataAgent: { diagnostics: { retentionDays: 30 } } }]));
  });

  it('takes another number of days', async () => {
    const user = await setup();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    await user.click(choice('Other'));
    expect(days()).toHaveValue(90);
    expect(save()).toBeDisabled();
    await user.clear(days());
    await user.type(days(), '120');
    await user.click(save());
    await waitFor(() => expect(saved()).toEqual([{ dataAgent: { diagnostics: { retentionDays: 120 } } }]));
  });

  it.each(['1', '6', '3651', '7.5', ''])('shows the error for "%s" days and will not save it', async (value) => {
    const user = await setup(stored(true, 45));
    expect(choice('Other')).toHaveAttribute('aria-pressed', 'true');
    expect(days()).toHaveValue(45);
    await user.clear(days());
    if (value) await user.type(days(), value);
    expect(days()).toHaveAttribute('aria-invalid', 'true');
    expect(days()).toHaveAccessibleDescription('0 to keep everything, or a whole number from 7 to 3650');
    expect(save()).toBeDisabled();
  });

  it('discards the changes', async () => {
    const user = await setup();
    await user.click(answersSwitch());
    await user.click(choice('30 days'));
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(answersSwitch()).toBeChecked();
    expect(choice('90 days')).toHaveAttribute('aria-pressed', 'true');
    expect(save()).toBeDisabled();
  });

  it('keeps the edits when someone else saved first', async () => {
    const user = await setup();
    vi.mocked(api.patch).mockRejectedValueOnce(new ApiError('Conflict', 409));
    vi.mocked(api.get).mockResolvedValue(settings(stored(true, 180), 5));
    await user.click(feedbackSwitch());
    await user.click(save());
    expect(await screen.findByText(/Settings were updated elsewhere/)).toBeInTheDocument();
    expect(feedbackSwitch()).not.toBeChecked();
    expect(choice('180 days')).toHaveAttribute('aria-pressed', 'true');
    expect(save()).toBeEnabled();
  });

  it('is read-only without system_settings:write', async () => {
    await setup(stored(true, 45), ['data_agent:diagnostics', 'system_settings:read']);
    expect(screen.getByText('Read-only: you can view these settings but not change them.')).toBeInTheDocument();
    expect(answersSwitch()).toBeDisabled();
    expect(feedbackSwitch()).toBeDisabled();
    expect(choice('90 days')).toBeDisabled();
    expect(days()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    // Reading is allowed, so the download is too.
    expect(choice('Download CSV')).toBeEnabled();
  });

  it('offers a retry when the settings cannot be read', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new ApiError('The server is not answering', 503));
    render(<AnswersSettingsTab />, { wrapperOptions: { user: { ...mockAdminUser, permissions: ALL } } });
    expect(await screen.findByText('The server is not answering')).toBeInTheDocument();
    vi.mocked(api.get).mockResolvedValue(settings(stored()));
    await userEvent.setup().click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(await screen.findByRole('heading', { name: 'History' })).toBeInTheDocument();
  });
});

describe('the download of the whole history', () => {
  const file = (over = {}) => ({ blob: new Blob(['x']), filename: 'answers.xlsx', truncated: false, count: 412, total: 412, ...over });

  it.each([['Download Excel (.xlsx)', 'xlsx'], ['Download CSV', 'csv']])('%s asks for %s and says how many answers it holds', async (name, format) => {
    vi.mocked(exportAllAnswers).mockResolvedValue(file());
    const user = await setup();
    await user.click(choice(name));
    expect(await screen.findByText('The file holds 412 answers.')).toBeInTheDocument();
    expect(exportAllAnswers).toHaveBeenCalledExactlyOnceWith(format);
    expect(saveBlob).toHaveBeenCalledTimes(1);
  });

  it('says when the file was cut', async () => {
    vi.mocked(exportAllAnswers).mockResolvedValue(file({ truncated: true, count: 10_000, total: 12_345 }));
    const user = await setup();
    await user.click(choice('Download CSV'));
    expect(await screen.findByText('Exported the newest 10,000 of 12,345 answers.')).toBeInTheDocument();
  });

  it('is hidden without data_agent:diagnostics', async () => {
    await setup(stored(), ['system_settings:read', 'system_settings:write']);
    expect(screen.queryByRole('heading', { name: 'Download the data' })).not.toBeInTheDocument();
  });

  it('cannot be used while Answers is off', async () => {
    await setup(stored(false));
    expect(choice('Download CSV')).toBeDisabled();
    expect(screen.getByText(/Turn it on and save to download/)).toBeInTheDocument();
  });
});

describe('on the Agent configuration page', () => {
  it.each([[ALL, true], [['system_settings:read'], false]])('one line in place of the form; with %j it links: %s', async (permissions, linked) => {
    vi.mocked(api.get).mockResolvedValue(settings(stored()));
    render(<AgentConfigPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions } } });
    expect(await screen.findByText(/how long the history is kept are in/)).toHaveTextContent('Answers › Settings.');
    const link = screen.queryByRole('link', { name: 'Answers › Settings' });
    if (linked) expect(link).toHaveAttribute('href', '/admin/settings/answers?tab=settings');
    else expect(link).not.toBeInTheDocument();
    expect(screen.queryByText('Diagnostics downloads')).not.toBeInTheDocument();
  });
});
