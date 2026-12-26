// The Settings tab of Administration → Answers (ANS.9, #980). It took over the
// diagnostics settings of Agent configuration (DIAG.5/DIAG.6, #520).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import { shortensHistory } from '../../../components/admin/retentionDays';
import { AnswersSettingsTab } from '../../../components/answers/AnswersSettingsTab';
import AgentConfigPage from '../../../pages/admin/AgentConfigPage';
import type { SystemSettings } from '../../../types';
import type { UsageRebuild } from '../../../types/answers';

vi.mock('../../../services/api', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../services/api')>();
  return { ...original, api: { ...original.api, get: vi.fn(), patch: vi.fn() }, getOntologies: vi.fn() };
});
vi.mock('../../../services/answers', () => ({ ANSWERS_EXPORT_MAX: 10_000, exportAllAnswers: vi.fn(), startUsageRebuild: vi.fn(), getUsageRebuild: vi.fn(), cancelUsageRebuild: vi.fn() }));
vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));
vi.mock('../../../components/admin/AgentConfigSettings', () => ({ AgentConfigSettings: () => null }));
vi.mock('../../../components/admin/LiveActivitySettingsForm', () => ({ LiveActivitySettingsForm: () => null }));

import { cancelUsageRebuild, exportAllAnswers, getUsageRebuild, startUsageRebuild } from '../../../services/answers';
import { api, ApiError, getOntologies } from '../../../services/api';
import { saveBlob } from '../../../utils/saveBlob';

const ALL = ['data_agent:diagnostics', 'system_settings:read', 'system_settings:write'];

const settings = (dataAgent: object | undefined, version = 1): SystemSettings =>
  ({ ui: { allowUserThemeOverride: true }, features: {}, dataAgent, updatedAt: '2026-12-20T10:30:00Z', updatedBy: { id: 'u1', email: 'maria@example.com' }, version }) as unknown as SystemSettings;
const stored = (enabled = true, retentionDays = 90, feedback = true) => ({ diagnostics: { enabled, retentionDays }, feedback: { enabled: feedback } });
const withUsage = (usage: object, base: object = stored()) => ({ ...base, usage });

async function setup(dataAgent: object | undefined = stored(), permissions = ALL, route = '/admin/settings/answers?tab=settings', onSwitchesChanged?: () => void) {
  vi.mocked(api.get).mockResolvedValue(settings(dataAgent));
  render(<AnswersSettingsTab onSwitchesChanged={onSwitchesChanged} />, { wrapperOptions: { route, user: { ...mockAdminUser, permissions } } });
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
  vi.mocked(getOntologies).mockResolvedValue({ items: [{ id: 'o1', name: 'Ventas' }, { id: 'o2', name: 'Compras' }, { id: 'o3', name: 'Vieja', status: 'deleting' }] } as Awaited<ReturnType<typeof getOntologies>>);
  vi.mocked(getUsageRebuild).mockResolvedValue(null);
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
      'Answers for administrators', 'Feedback in chats', 'Record question usage', 'History', 'Keep usage for', 'Rebuild usage', 'Download the data', 'Always recorded',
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

describe('question usage', () => {
  const usageSwitch = () => screen.getByRole('switch', { name: 'Record question usage' });
  const usageDays = () => screen.getByRole('spinbutton', { name: 'Days usage is kept' });

  it('is on and kept always by default, and says what it records', async () => {
    await setup();
    expect(usageSwitch()).toBeChecked();
    expect(screen.getByText(/It changes no answer and stores no question, query or value\./)).toBeInTheDocument();
    expect(choice('Always')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  });

  it('says, while off, that a later rebuild also records the answers given meanwhile', async () => {
    await setup(withUsage({ enabled: false, retentionDays: 0 }));
    expect(usageSwitch()).not.toBeChecked();
    expect(
      screen.getByText('New answers are not recorded and the Questions tab is hidden. What was recorded is kept. A later rebuild also records answers given while this is off.'),
    ).toBeInTheDocument();
  });

  it('saves only the switch, and tells the page', async () => {
    const onSaved = vi.fn();
    const user = await setup(stored(), ALL, undefined, onSaved);
    await user.click(usageSwitch());
    expect(onSaved).not.toHaveBeenCalled();
    await user.click(save());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(saved()).toEqual([{ dataAgent: { usage: { enabled: false } } }]);
  });

  it('asks before it keeps usage for a number of days', async () => {
    const user = await setup();
    await user.click(choice('A number of days'));
    expect(usageDays()).toHaveValue(365);
    await user.click(save());
    const dialog = await screen.findByRole('dialog', { name: 'Keep usage for 365 days only?' });
    expect(dialog).toHaveTextContent('No answer, chat or rating is deleted.');
    expect(saved()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Shorten the usage' }));
    await waitFor(() => expect(saved()).toEqual([{ dataAgent: { usage: { retentionDays: 365 } } }]));
  });

  it('goes back to Always without a question', async () => {
    const user = await setup(withUsage({ enabled: true, retentionDays: 200 }));
    expect(usageDays()).toHaveValue(200);
    await user.click(choice('Always'));
    await user.click(save());
    await waitFor(() => expect(saved()).toEqual([{ dataAgent: { usage: { retentionDays: 0 } } }]));
  });

  it.each(['0', '29', '3651', '45.5', ''])('will not save "%s" days', async (value) => {
    const user = await setup(withUsage({ enabled: true, retentionDays: 200 }));
    await user.clear(usageDays());
    if (value) await user.type(usageDays(), value);
    expect(usageDays()).toHaveAccessibleDescription('A whole number from 30 to 3650');
    expect(save()).toBeDisabled();
  });
});

describe('Rebuild usage', () => {
  const job = (progress: Partial<UsageRebuild['progress']> = {}, counts = { answersRead: 800, recordsWritten: 512, skipped: 288 }): UsageRebuild => ({
    jobId: 'j1',
    progress: {
      kind: 'usage_rebuild', status: 'running', steps: [{ key: 'read_answers', status: 'running', done: counts.answersRead, total: 1240 }], percent: 65,
      startedAt: '2026-12-26T10:00:00Z', heartbeatAt: null, finishedAt: null, errorCode: null, canCancel: true, canRetry: false, counts, ...progress,
    } as UsageRebuild['progress'],
  });
  const ended = (status: string, over: Partial<UsageRebuild['progress']> = {}, counts?: { answersRead: number; recordsWritten: number; skipped: number }) =>
    job({ status, percent: 100, finishedAt: '2026-12-26T10:05:00Z', canCancel: false, ...over } as Partial<UsageRebuild['progress']>, counts);
  const CHOSEN = '/admin/settings/answers?tab=settings&ontology=o1';
  const start = () => screen.getByRole('button', { name: 'Rebuild usage' });
  const card = () => screen.findByRole('region', { name: 'Usage rebuild' });

  it('starts for the ontology chosen there, and follows it', async () => {
    vi.mocked(startUsageRebuild).mockResolvedValue(job());
    const user = await setup();
    expect(start()).toBeDisabled();
    expect(getUsageRebuild).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Ontology' })).not.toHaveAttribute('aria-disabled'));
    await user.click(screen.getByRole('combobox', { name: 'Ontology' }));
    // An ontology that is being deleted cannot be chosen.
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Ventas', 'Compras']);
    await user.click(screen.getByRole('option', { name: 'Compras' }));
    await waitFor(() => expect(start()).toBeEnabled());
    await user.click(start());
    expect(startUsageRebuild).toHaveBeenCalledExactlyOnceWith('o2');
    expect(await card()).toHaveTextContent('800 of 1,240 answers read');
    expect(start()).toBeDisabled();
  });

  it('follows a rebuild that runs when the page opens', async () => {
    vi.mocked(getUsageRebuild).mockResolvedValue(job());
    await setup(stored(), ALL, CHOSEN);
    const region = await card();
    expect(getUsageRebuild).toHaveBeenCalledWith('o1');
    expect(region).toHaveTextContent('Reading the stored answers');
    expect(region).toHaveTextContent('512 records written');
    expect(region).toHaveTextContent('288 skipped');
    expect(region).toHaveTextContent(/Skipped answers already have an up-to-date record, are older than usage is kept, or could not be saved\./);
    expect(within(region).getByRole('progressbar', { name: 'Progress of the rebuild' })).toHaveAttribute('aria-valuenow', '65');
    expect(start()).toBeDisabled();
  });

  it('asks before it cancels, then waits for the end', async () => {
    vi.mocked(getUsageRebuild).mockResolvedValue(job());
    vi.mocked(cancelUsageRebuild).mockResolvedValue(job({ canCancel: false }));
    const user = await setup(stored(), ALL, CHOSEN);
    await user.click(within(await card()).getByRole('button', { name: 'Cancel' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel the rebuild?' });
    expect(cancelUsageRebuild).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel the rebuild' }));
    expect(await screen.findByRole('button', { name: 'Cancelling…' })).toBeDisabled();
    expect(cancelUsageRebuild).toHaveBeenCalledExactlyOnceWith('o1', 'j1');
  });

  it('shows the end of one that ended before the cancel came', async () => {
    vi.mocked(getUsageRebuild).mockResolvedValueOnce(job()).mockResolvedValue(ended('completed'));
    vi.mocked(cancelUsageRebuild).mockRejectedValue(new ApiError('Not running', 409, 'USAGE_REBUILD_NOT_RUNNING'));
    const user = await setup(stored(), ALL, CHOSEN);
    await user.click(within(await card()).getByRole('button', { name: 'Cancel' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel the rebuild' }));
    expect(await screen.findByText('Usage is rebuilt')).toBeInTheDocument();
    expect(screen.queryByText('Not running')).not.toBeInTheDocument();
  });

  it.each([
    ['completed with skipped answers', ended('completed'), ['Usage is rebuilt', '800 answers read', '512 records written', '288 skipped', 'Skipped answers already have']],
    ['nothing to add', ended('completed', {}, { answersRead: 5, recordsWritten: 0, skipped: 5 }), ['No record was added', '0 records written', '5 skipped']],
    ['no answer', ended('completed', {}, { answersRead: 0, recordsWritten: 0, skipped: 0 }), ['Nothing to rebuild', 'This ontology has no stored answer.']],
    ['cancelled', ended('cancelled'), ['The rebuild was stopped', 'The records it wrote stay.']],
    ['interrupted', ended('failed', { errorCode: 'interrupted' }), ['The rebuild did not finish', 'Knecta restarted while it was running. Rebuild again to go on.', 'The records it wrote stay.']],
    ['not saved', ended('failed', { errorCode: 'rebuild_failed' }, { answersRead: 9, recordsWritten: 0, skipped: 9 }), ['No record could be saved. Try again later.']],
    ['an unknown code', ended('failed', { errorCode: 'boom' }), ['Something went wrong. Rebuild again to go on.']],
  ])('%s: says how it ended, and can start again', async (_name, last, texts) => {
    vi.mocked(getUsageRebuild).mockResolvedValue(last);
    await setup(stored(), ALL, CHOSEN);
    const region = await card();
    for (const text of texts) expect(region).toHaveTextContent(text);
    expect(region).not.toHaveTextContent(/boom|rebuild_failed/);
    expect(within(region).queryByRole('button')).not.toBeInTheDocument();
    expect(start()).toBeEnabled();
  });

  it('stops following when usage or Answers was turned off elsewhere, and says so', async () => {
    vi.mocked(getUsageRebuild).mockResolvedValueOnce(job()).mockRejectedValue(new ApiError('Not Found', 404));
    const user = await setup(stored(), ALL, CHOSEN);
    await card();
    // A tab that shows again asks at once.
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText(/^Question usage or Answers was turned off, or this ontology was deleted\./)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Usage rebuild' })).not.toBeInTheDocument();
    expect(getUsageRebuild).toHaveBeenCalledTimes(2);
    fireEvent(document, new Event('visibilitychange'));
    expect(getUsageRebuild).toHaveBeenCalledTimes(2);
    // Turned on again, it is found again.
    vi.mocked(getUsageRebuild).mockResolvedValue(job());
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await card()).toHaveTextContent('Reading the stored answers');
    expect(screen.queryByText(/was turned off/)).not.toBeInTheDocument();
  });

  it('says the same when a cancel finds it turned off, and keeps following after any other failure', async () => {
    vi.mocked(getUsageRebuild).mockResolvedValue(job());
    vi.mocked(cancelUsageRebuild).mockRejectedValueOnce(new ApiError('The server is not answering', 503)).mockRejectedValue(new ApiError('Not Found', 404));
    const user = await setup(stored(), ALL, CHOSEN);
    const cancel = async () => {
      await user.click(within(await card()).getByRole('button', { name: 'Cancel' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Cancel the rebuild' }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
    };
    await cancel();
    expect(await screen.findByText('The server is not answering')).toBeInTheDocument();
    await cancel();
    expect(await screen.findByText(/^Question usage or Answers was turned off/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Usage rebuild' })).not.toBeInTheDocument();
  });

  it('follows the one that someone else started', async () => {
    vi.mocked(getUsageRebuild).mockResolvedValueOnce(null).mockResolvedValue(job());
    vi.mocked(startUsageRebuild).mockRejectedValue(new ApiError('Already running', 409, 'USAGE_REBUILD_RUNNING'));
    const user = await setup(stored(), ALL, CHOSEN);
    await waitFor(() => expect(start()).toBeEnabled());
    await user.click(start());
    expect(await card()).toHaveTextContent('Reading the stored answers');
    expect(screen.queryByText('Already running')).not.toBeInTheDocument();
  });

  it('says why it could not start, and lets the person try again', async () => {
    vi.mocked(startUsageRebuild).mockRejectedValue(new ApiError('This ontology is being deleted', 409, 'ONTOLOGY_DELETING'));
    const user = await setup(stored(), ALL, CHOSEN);
    await waitFor(() => expect(start()).toBeEnabled());
    await user.click(start());
    expect(await screen.findByText('This ontology is being deleted')).toBeInTheDocument();
    expect(start()).toBeEnabled();
  });

  it.each([
    ['usage', withUsage({ enabled: false, retentionDays: 0 }), 'Record question usage is off.'],
    ['Answers', stored(false), 'Answers for administrators is off.'],
  ])('cannot be used while %s is off', async (_name, dataAgent, text) => {
    await setup(dataAgent, ALL, CHOSEN);
    expect(screen.getByText(new RegExp(`${text} Turn it on and save to rebuild`))).toBeInTheDocument();
    expect(start()).toBeDisabled();
    expect(getUsageRebuild).not.toHaveBeenCalled();
  });

  it('is hidden without data_agent:diagnostics', async () => {
    await setup(stored(), ['system_settings:read', 'system_settings:write']);
    expect(screen.queryByRole('heading', { name: 'Rebuild usage' })).not.toBeInTheDocument();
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
