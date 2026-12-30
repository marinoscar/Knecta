import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import { SemanticModelSettingsForm, maxCandidatesError, maxDomainsError, queryDatasetsError, sampleKeysError } from '../../../components/admin/SemanticModelSettingsForm';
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

  it('has the random-row switch on unless it was turned off, and saves only it (#1345)', async () => {
    const user = userEvent.setup();
    renderForm();
    const random = screen.getByLabelText('Profile random rows');
    expect(random).toBeChecked();
    await user.click(random);
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ profiling: { randomSample: false } }));
  });

  it('shows the random-row switch off when it is stored off (#1345)', () => {
    renderForm({ profiling: { randomSample: false } } as never);
    expect(screen.getByLabelText('Profile random rows')).not.toBeChecked();
  });

  it('has both evidence switches on by default, and saves only what changed (#1347)', async () => {
    const user = userEvent.setup();
    renderForm();
    const learn = screen.getByLabelText('Learn from existing SQL');
    const views = screen.getByLabelText('Read view definitions');
    expect(learn).toBeChecked();
    expect(views).toBeChecked();
    await user.click(views);
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ evidence: { views: { enabled: false } } }));
    await user.click(views);
    await user.click(learn);
    expect(views).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ evidence: { enabled: false } }));
  });

  it('shows the stored evidence switches (#1347)', () => {
    renderForm({ evidence: { enabled: true, views: { enabled: false } } });
    expect(screen.getByLabelText('Learn from existing SQL')).toBeChecked();
    expect(screen.getByLabelText('Read view definitions')).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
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

describe('SemanticModelSettingsForm, traces of AI suggestions and drafts (#741)', () => {
  const onSave = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const renderForm = (props: Partial<React.ComponentProps<typeof SemanticModelSettingsForm>> = {}) =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} onSave={onSave} {...props} />, { wrapperOptions: { user: mockAdminUser } });
  const days = () => screen.getByLabelText('Keep AI suggestion and draft traces for (days)');
  const save = () => screen.getByRole('button', { name: 'Save Changes' });

  it('loads the stored days, and 90 when the API returns none', () => {
    const { unmount } = renderForm({ traces: { retentionDays: 30 } });
    expect(days()).toHaveValue(30);
    unmount();
    renderForm();
    expect(days()).toHaveValue(90);
    expect(save()).toBeDisabled();
  });

  it('saves 0 (keep everything), and only that block', async () => {
    const user = userEvent.setup();
    renderForm({ traces: { retentionDays: 90 } });
    await user.clear(days());
    await user.type(days(), '0');
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ traces: { retentionDays: 0 } }));
  });

  it.each(['', '3', '3651', '7.5'])('refuses "%s": message, no save', async (text) => {
    const user = userEvent.setup();
    renderForm({ traces: { retentionDays: 90 } });
    await user.clear(days());
    if (text) await user.type(days(), text);
    expect(screen.getByText('0 to keep everything, or a whole number from 7 to 3650')).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('is read-only when disabled', () => {
    renderForm({ disabled: true });
    expect(days()).toBeDisabled();
  });
});

describe('SemanticModelSettingsForm, time limit of a model call (#828)', () => {
  const onSave = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const renderForm = (props: Partial<React.ComponentProps<typeof SemanticModelSettingsForm>> = {}) =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} onSave={onSave} {...props} />, { wrapperOptions: { user: mockAdminUser } });
  const seconds = () => screen.getByLabelText('Model call time limit (s)');
  const save = () => screen.getByRole('button', { name: 'Save Changes' });

  it('loads the stored seconds, and 120 when the API returns none', () => {
    const { unmount } = renderForm({ llm: { callTimeoutSeconds: 40 } });
    expect(seconds()).toHaveValue(40);
    unmount();
    renderForm();
    expect(seconds()).toHaveValue(120);
    expect(save()).toBeDisabled();
  });

  it.each(['0', '10', '1800'])('saves %s, and only that block', async (text) => {
    const user = userEvent.setup();
    renderForm({ llm: { callTimeoutSeconds: 120 } });
    await user.clear(seconds());
    await user.type(seconds(), text);
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ llm: { callTimeoutSeconds: Number(text) } }));
  });

  it.each(['', '9', '1801', '10.5'])('refuses "%s": message, no save', async (text) => {
    const user = userEvent.setup();
    renderForm({ llm: { callTimeoutSeconds: 120 } });
    await user.clear(seconds());
    if (text) await user.type(seconds(), text);
    expect(screen.getByText('0 for no limit, or a whole number from 10 to 1800')).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('is read-only when disabled', () => {
    renderForm({ disabled: true });
    expect(seconds()).toBeDisabled();
  });
});

describe('SemanticModelSettingsForm, output token limit (#845)', () => {
  const onSave = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const renderForm = (props: Partial<React.ComponentProps<typeof SemanticModelSettingsForm>> = {}) =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} onSave={onSave} {...props} />, { wrapperOptions: { user: mockAdminUser } });
  const tokens = () => screen.getByLabelText('Maximum output tokens per model call');
  const save = () => screen.getByRole('button', { name: 'Save Changes' });

  it('loads the stored limit, and 16000 when the API returns none', () => {
    const { unmount } = renderForm({ llm: { maxOutputTokens: 32000 } });
    expect(tokens()).toHaveValue(32000);
    unmount();
    renderForm();
    expect(tokens()).toHaveValue(16000);
    expect(save()).toBeDisabled();
  });

  it('saves 0 (no limit), and only that block', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.clear(tokens());
    await user.type(tokens(), '0');
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ llm: { maxOutputTokens: 0 } }));
  });

  it.each(['', '500', '200000'])('refuses "%s": message, no save', async (text) => {
    const user = userEvent.setup();
    renderForm();
    await user.clear(tokens());
    if (text) await user.type(tokens(), text);
    expect(screen.getByText('0 for no limit, or a whole number from 1,000 to 128,000')).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('is read-only when disabled', () => {
    renderForm({ disabled: true });
    expect(tokens()).toBeDisabled();
  });
});

describe('SemanticModelSettingsForm, the two limits of a model call together (#828, #845)', () => {
  const onSave = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const renderForm = () =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} llm={{ callTimeoutSeconds: 60, maxOutputTokens: 32000 }} onSave={onSave} />, { wrapperOptions: { user: mockAdminUser } });
  const seconds = () => screen.getByLabelText('Model call time limit (s)');
  const tokens = () => screen.getByLabelText('Maximum output tokens per model call');
  const save = () => screen.getByRole('button', { name: 'Save Changes' });
  const type = async (user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string) => {
    await user.clear(field);
    await user.type(field, text);
  };

  it('shows both in the one "Model calls" section', () => {
    renderForm();
    expect(screen.getAllByRole('heading', { name: 'Model calls' })).toHaveLength(1);
    const section = screen.getByRole('region', { name: 'Model calls' });
    expect(section).toContainElement(seconds());
    expect(section).toContainElement(tokens());
  });

  it('saves both when both change', async () => {
    const user = userEvent.setup();
    renderForm();
    await type(user, seconds(), '30');
    await type(user, tokens(), '8000');
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ llm: { callTimeoutSeconds: 30, maxOutputTokens: 8000 } }));
  });

  it('does not save one while the other is out of range', async () => {
    const user = userEvent.setup();
    renderForm();
    await type(user, seconds(), '9');
    await type(user, tokens(), '8000');
    expect(save()).toBeDisabled();
    await type(user, seconds(), '10');
    expect(save()).toBeEnabled();
    await type(user, tokens(), '999');
    expect(save()).toBeDisabled();
  });
});

describe('the Semantic models admin card', () => {
  it('is declared with the permission the API enforces and the route of its page', () => {
    const card = ADMIN_SECTIONS.flatMap((s) => s.cards).find((c) => c.title === 'Semantic models');
    expect(card).toMatchObject({ path: '/admin/settings/semantic-models', permission: 'system_settings:read' });
  });
});

describe('SemanticModelSettingsForm: datasets from a query (#672)', () => {
  const onSave = vi.fn();
  const onSaveQueryDatasets = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSaveQueryDatasets.mockResolvedValue(undefined);
  });
  const renderForm = (queryDatasets?: React.ComponentProps<typeof SemanticModelSettingsForm>['queryDatasets']) =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} onSave={onSave} queryDatasets={queryDatasets} onSaveQueryDatasets={onSaveQueryDatasets} />, { wrapperOptions: { user: mockAdminUser } });

  it('checks each number against its range', () => {
    expect(queryDatasetsError('maxQueryLength', '20000')).toBeNull();
    expect(queryDatasetsError('maxQueryLength', '999')).toBe('A whole number from 1,000 to 100,000');
    expect(queryDatasetsError('testRowLimit', '201')).toBe('A whole number from 1 to 200');
    expect(queryDatasetsError('testTimeoutSeconds', '4.5')).toBe('A whole number from 5 to 300');
  });

  it('shows the defaults when the API returns none', () => {
    renderForm(undefined);
    expect(screen.getByLabelText('Allow datasets from a query')).toBeChecked();
    expect(screen.getByLabelText('Ask AI to draft the query')).toBeChecked();
    expect(screen.getByLabelText('Longest query, in characters')).toHaveValue(20000);
    expect(screen.getByLabelText('Rows a test shows')).toHaveValue(50);
    expect(screen.getByLabelText('Seconds a test may take')).toHaveValue(30);
    expect(screen.getByRole('button', { name: 'Save query settings' })).toBeDisabled();
  });

  it('saves the whole block, and not the domains', async () => {
    const user = userEvent.setup();
    renderForm({ enabled: true, maxQueryLength: 20000, testRowLimit: 50, testTimeoutSeconds: 30, ai: { enabled: true } });
    await user.click(screen.getByLabelText('Ask AI to draft the query'));
    const rows = screen.getByLabelText('Rows a test shows');
    await user.clear(rows);
    await user.type(rows, '100');
    await user.click(screen.getByRole('button', { name: 'Save query settings' }));
    await waitFor(() => expect(onSaveQueryDatasets).toHaveBeenCalledWith({ enabled: true, maxQueryLength: 20000, testRowLimit: 100, testTimeoutSeconds: 30, ai: { enabled: false } }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('does not save a number out of range', async () => {
    const user = userEvent.setup();
    renderForm(undefined);
    const seconds = screen.getByLabelText('Seconds a test may take');
    await user.clear(seconds);
    await user.type(seconds, '2');
    expect(screen.getByText('A whole number from 5 to 300')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save query settings' })).toBeDisabled();
  });

  it('has no query card where the page gives no way to save it', () => {
    render(<SemanticModelSettingsForm domains={undefined} onSave={onSave} />, { wrapperOptions: { user: mockAdminUser } });
    expect(screen.queryByText('Datasets from a query')).not.toBeInTheDocument();
  });
});

describe('SemanticModelSettingsForm, context files (#1337)', () => {
  const onSave = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const renderForm = (contextFiles?: React.ComponentProps<typeof SemanticModelSettingsForm>['contextFiles']) =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} contextFiles={contextFiles} onSave={onSave} />, { wrapperOptions: { user: mockAdminUser } });
  const pdfMb = () => screen.getByLabelText('Largest PDF (MB)');
  const pages = () => screen.getByLabelText('Most pages of a PDF');
  const save = () => screen.getByRole('button', { name: 'Save Changes' });

  it('shows the defaults when the API returns none', () => {
    renderForm();
    expect(pdfMb()).toHaveValue(50);
    expect(pages()).toHaveValue(1000);
  });

  it.each([
    ['maxPdfMb', pdfMb, '20', { maxPdfMb: 20 }],
    ['maxPages', pages, '300', { maxPages: 300 }],
  ])('saves only %s when only it changed', async (_key, field, value, files) => {
    const user = userEvent.setup();
    renderForm({ maxPdfMb: 30, maxPages: 500 });
    await user.clear(field());
    await user.type(field(), value);
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ context: { files } }));
  });

  it.each([
    ['maxPdfMb', pdfMb, '51', 'A whole number from 1 to 50'],
    ['maxPages', pages, '9', 'A whole number from 10 to 5000'],
  ])('refuses %s out of range', async (_key, field, value, message) => {
    const user = userEvent.setup();
    renderForm();
    await user.clear(field());
    await user.type(field(), value);
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });
});

describe('SemanticModelSettingsForm, statements before a join is suggested (#1348)', () => {
  const onSave = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const renderForm = (props: Partial<React.ComponentProps<typeof SemanticModelSettingsForm>> = {}) =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} onSave={onSave} {...props} />, { wrapperOptions: { user: mockAdminUser } });
  const field = () => screen.getByLabelText('Statements that must show the same join before it is suggested');
  const save = () => screen.getByRole('button', { name: 'Save Changes' });
  const stored = (minFingerprints: number, enabled = true) => ({ evidence: { enabled, views: { enabled: true }, minFingerprints } });

  it('loads the stored number, and 3 when the API returns none', () => {
    const { unmount } = renderForm(stored(7));
    expect(field()).toHaveValue(7);
    expect(save()).toBeDisabled();
    unmount();
    renderForm();
    expect(field()).toHaveValue(3);
  });

  it.each(['1', '100'])('saves %s, and only that key', async (text) => {
    const user = userEvent.setup();
    renderForm(stored(3));
    await user.clear(field());
    await user.type(field(), text);
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ evidence: { minFingerprints: Number(text) } }));
  });

  it.each(['', '0', '101', '2.5'])('refuses "%s": message, no save', async (text) => {
    const user = userEvent.setup();
    renderForm(stored(3));
    await user.clear(field());
    if (text) await user.type(field(), text);
    expect(screen.getByText('A whole number from 1 to 100')).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('is disabled with "Learn from existing SQL" off, and a number out of range there does not block the save', async () => {
    const user = userEvent.setup();
    renderForm(stored(3));
    await user.clear(field());
    await user.type(field(), '500');
    expect(save()).toBeDisabled();
    await user.click(screen.getByLabelText('Learn from existing SQL'));

    expect(field()).toBeDisabled();
    expect(field()).toHaveValue(3);
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ evidence: { enabled: false } }));
  });

  it('is disabled when the form is, and when evidence is stored off', () => {
    const { unmount } = renderForm({ ...stored(3), disabled: true });
    expect(field()).toBeDisabled();
    unmount();
    renderForm(stored(3, false));
    expect(field()).toBeDisabled();
  });
});

describe('SemanticModelSettingsForm, large contexts (#1339)', () => {
  const onSave = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
  });
  const renderForm = (props: { wholeShare?: number; callShare?: number } = {}) =>
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} onSave={onSave} {...props} />, { wrapperOptions: { user: mockAdminUser } });
  const whole = () => screen.getByLabelText('Read all of a context up to (%)');
  const call = () => screen.getByLabelText('Most context in one call (%)');
  const save = () => screen.getByRole('button', { name: 'Save Changes' });
  const type = async (user: ReturnType<typeof userEvent.setup>, field: HTMLElement, value: string) => {
    await user.clear(field);
    if (value) await user.type(field, value);
  };

  it('shows the shares as percentages, and the defaults when the API returns none', () => {
    const { unmount } = renderForm();
    expect(whole()).toHaveValue(25);
    expect(call()).toHaveValue(40);
    unmount();
    renderForm({ wholeShare: 0.29, callShare: 0.575 });
    expect(whole()).toHaveValue(29);
    expect(call()).toHaveValue(57.5);
    // A stored share that is not a whole percentage is no error until it is changed
    expect(screen.queryByText(/A whole number/)).not.toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it.each([
    ['wholeShare', whole, '30', { wholeShare: 0.3 }],
    ['callShare', call, '55', { callShare: 0.55 }],
  ])('saves only %s, as a share, when only it changed', async (_key, field, value, context) => {
    const user = userEvent.setup();
    renderForm({ wholeShare: 0.25, callShare: 0.4 });
    await type(user, field(), value);
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ context }));
  });

  it.each([
    ['wholeShare', whole, '4', 'A whole number from 5 to 90'],
    ['wholeShare', whole, '91', 'A whole number from 5 to 90'],
    ['wholeShare', whole, '', 'A whole number from 5 to 90'],
    ['callShare', call, '9', 'A whole number from 10 to 90'],
    ['callShare', call, '40.5', 'A whole number from 10 to 90'],
  ])('refuses %s "%s"', async (_key, field, value, message) => {
    const user = userEvent.setup();
    renderForm();
    await type(user, field(), value);
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('refuses a second share below the first, and takes an equal one', async () => {
    const user = userEvent.setup();
    renderForm();
    await type(user, call(), '24');
    expect(screen.getByText('Not less than the share above')).toBeInTheDocument();
    expect(save()).toBeDisabled();
    await type(user, call(), '25');
    expect(screen.queryByText('Not less than the share above')).not.toBeInTheDocument();
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ context: { callShare: 0.25 } }));
  });

  it('refuses it also when only the first share was raised over the second', async () => {
    const user = userEvent.setup();
    renderForm();
    await type(user, whole(), '50');
    expect(screen.getByText('Not less than the share above')).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('sends the shares and the file limits that changed in one block', async () => {
    const user = userEvent.setup();
    renderForm();
    await type(user, whole(), '10');
    await type(user, screen.getByLabelText('Most pages of a PDF'), '300');
    await user.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ context: { files: { maxPages: 300 }, wholeShare: 0.1 } }));
  });
});

describe('the Context and evidence group (#1351)', () => {
  it('holds the eleven settings of context, evidence, query history and the random sample', () => {
    render(<SemanticModelSettingsForm domains={{ enabled: true, max: 12 }} onSave={vi.fn()} />, { wrapperOptions: { user: mockAdminUser } });
    const group = within(screen.getByRole('region', { name: 'Context and evidence' }));
    expect(group.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Context files', 'Large contexts', 'Learn from how the data is used', 'Sample of the data',
    ]);
    expect(group.getAllByRole('spinbutton')).toHaveLength(7);
    expect(group.getAllByRole('checkbox')).toHaveLength(4);
  });
});
