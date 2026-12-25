// Administration → Diagnostics (DIAG.6, #520).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import DiagnosticsPage, { filtersFromParams } from '../../../pages/admin/DiagnosticsPage';
import type { DiagnosticsListResponse, DiagnosticsSummary } from '../../../types/diagnostics';

vi.mock('../../../services/diagnostics', () => ({
  DIAGNOSTICS_EXPORT_MAX: 500,
  getOntologyDiagnostics: vi.fn(),
  downloadOntologyMessageDiagnostics: vi.fn(),
  exportOntologyDiagnostics: vi.fn(),
}));
vi.mock('../../../services/api', () => ({ getOntologies: vi.fn(), getUsers: vi.fn() }));
vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

import { downloadOntologyMessageDiagnostics, exportOntologyDiagnostics, getOntologyDiagnostics } from '../../../services/diagnostics';
import { getOntologies, getUsers } from '../../../services/api';
import { saveBlob } from '../../../utils/saveBlob';

const viewer: MockUser = { ...mockAdminUser, permissions: ['data_agent:diagnostics'] };
const withUsers: MockUser = { ...mockAdminUser, permissions: ['data_agent:diagnostics', 'users:read'] };

const MARIA = 'a1b2c3d4-0000-0000-0000-000000000001';
const JAVIER = 'ffee0011-0000-0000-0000-000000000002';
const SECRET_QUESTION = '¿Cuánto gana Javier Castillo?';

const row = (over: Partial<DiagnosticsSummary> = {}): DiagnosticsSummary => ({
  messageId: 'm1',
  chatId: 'c1',
  userId: MARIA,
  createdAt: '2026-12-20T15:00:00Z',
  mode: 'standard',
  outcome: 'answer',
  status: 'complete',
  tier: 'simple',
  durationMs: 4200,
  llmCalls: 3,
  costUsd: 0.012,
  rating: null,
  reviewRequested: false,
  signals: [],
  ...over,
});

const rows = [
  // A stray question, as a faulty API might send it: it must never show.
  { ...row(), question: SECRET_QUESTION } as DiagnosticsSummary,
  row({
    messageId: 'm2',
    userId: JAVIER,
    mode: 'deep_research',
    outcome: 'error',
    rating: 'down',
    reviewRequested: true,
    costUsd: null,
    signals: ['repair_used', 'brand_new_signal'],
  }),
];

const list = (items: DiagnosticsSummary[] = rows, total = items.length): DiagnosticsListResponse => ({
  items,
  total,
  page: 1,
  pageSize: 25,
  totalPages: Math.ceil(total / 25),
});

const file = (over = {}) => ({ blob: new Blob(['x']), filename: 'export.jsonl', truncated: false, count: null, total: null, ...over });

let location = '';
function Where() {
  location = useLocation().search;
  return null;
}
const query = () => Object.fromEntries(new URLSearchParams(location));

let restore: (() => void) | null = null;

function renderPage(search = '?ontology=o1', user: MockUser = viewer, width = 1600) {
  restore = mockViewportWidth(width);
  render(
    <>
      <DiagnosticsPage />
      <Where />
    </>,
    { wrapperOptions: { route: `/admin/settings/diagnostics${search}`, user } },
  );
  return userEvent.setup();
}

const lastQuery = () => vi.mocked(getOntologyDiagnostics).mock.lastCall!;
const exportButton = () => screen.getByRole('button', { name: 'Export' });
const combo = (name: string) => screen.getByRole('combobox', { name: new RegExp(`^${name}`) });
const table = () => screen.findByRole('table');

async function choose(user: ReturnType<typeof userEvent.setup>, field: string, option: string) {
  await user.click(combo(field));
  await user.click(await screen.findByRole('option', { name: option }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getOntologies).mockResolvedValue({ items: [{ id: 'o1', name: 'Ventas' }] } as Awaited<ReturnType<typeof getOntologies>>);
  vi.mocked(getUsers).mockResolvedValue({
    items: [{ id: MARIA, displayName: 'María López', providerDisplayName: null, email: 'maria@example.com' }],
  } as unknown as Awaited<ReturnType<typeof getUsers>>);
  vi.mocked(getOntologyDiagnostics).mockResolvedValue(list());
  vi.mocked(exportOntologyDiagnostics).mockResolvedValue(file());
  vi.mocked(downloadOntologyMessageDiagnostics).mockResolvedValue(file({ filename: 'one.json' }));
});

afterEach(() => {
  restore?.();
  restore = null;
});

describe('before an ontology is chosen', () => {
  it('asks for one, with no filters, no export and no request', async () => {
    renderPage('');
    expect(screen.getByRole('heading', { level: 1, name: 'Diagnostics' })).toBeInTheDocument();
    expect(screen.getByText('Choose an ontology')).toBeInTheDocument();
    await waitFor(() => expect(combo('Ontology')).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryByRole('region', { name: 'Filters' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();
    expect(getOntologyDiagnostics).not.toHaveBeenCalled();
  });

  it('puts the chosen ontology in the address and lists its answers', async () => {
    const user = renderPage('');
    await waitFor(() => expect(combo('Ontology')).not.toHaveAttribute('aria-disabled', 'true'));
    await choose(user, 'Ontology', 'Ventas');
    expect(query()).toEqual({ ontology: 'o1' });
    await table();
    expect(getOntologyDiagnostics).toHaveBeenCalledWith('o1', expect.objectContaining({ page: 1, pageSize: 25 }));
  });
});

describe('the list', () => {
  it('shows outcome, mode, rating, "review asked" and the signals of each answer', async () => {
    renderPage();
    const [, first, second] = within(await table()).getAllByRole('row');
    expect(first).toHaveTextContent('Answered');
    expect(first).toHaveTextContent('Standard');
    expect(first).toHaveTextContent('Not rated');
    expect(first).toHaveTextContent('None');
    expect(second).toHaveTextContent('Failed');
    expect(second).toHaveTextContent('Deep research');
    expect(second).toHaveTextContent('Not helpful · review asked');
    expect(second).toHaveTextContent('Not known');
    const signals = within(second).getByRole('list', { name: 'Signals' });
    expect(within(signals).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Query repaired', 'Brand new signal']);
  });

  it.each([
    ['a table', 1600],
    ['cards', 390],
  ])('never renders a question, as %s', async (_name, width) => {
    renderPage('?ontology=o1', viewer, width);
    expect(await screen.findByText('Not helpful · review asked')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(SECRET_QUESTION);
    expect(document.body.innerHTML).not.toContain('Javier Castillo');
  });

  it('writes the tier of a request to change data in words (#856)', async () => {
    vi.mocked(getOntologyDiagnostics).mockResolvedValue({ ...list(), items: [row({ tier: 'write_request', outcome: 'cannot_answer' })], total: 1 });
    renderPage();
    expect(await screen.findByText('Tier: write request')).toBeInTheDocument();
    expect(screen.queryByText(/write_request/)).not.toBeInTheDocument();
  });

  it('shows cards on a phone, each with its download button', async () => {
    renderPage('?ontology=o1', viewer, 390);
    const cards = await screen.findByRole('list', { name: 'Answers' });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(within(cards).getAllByRole('button', { name: /^Download diagnostics, / })).toHaveLength(2);
  });

  it('names who asked with users:read, and shortens the id of an unknown person', async () => {
    renderPage('?ontology=o1', withUsers);
    expect(await screen.findByText('María López')).toBeInTheDocument();
    expect(screen.getByText('User ffee0011')).toBeInTheDocument();
    expect(getUsers).toHaveBeenCalledWith({ pageSize: 100 });
  });

  it('shows shortened ids without users:read and does not ask for users', async () => {
    renderPage();
    expect(await screen.findByText('User a1b2c3d4')).toBeInTheDocument();
    expect(getUsers).not.toHaveBeenCalled();
  });

  it('shows the error with Retry', async () => {
    vi.mocked(getOntologyDiagnostics).mockRejectedValueOnce(new Error('The server is busy'));
    const user = renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The server is busy');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    await table();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says when nobody has asked yet', async () => {
    vi.mocked(getOntologyDiagnostics).mockResolvedValue(list([]));
    renderPage();
    expect(await screen.findByText('No answers yet')).toBeInTheDocument();
    expect(await screen.findByText(/about Ventas yet/)).toBeInTheDocument();
    expect(exportButton()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });

  it('offers "Clear filters" when the filters match nothing', async () => {
    vi.mocked(getOntologyDiagnostics).mockResolvedValue(list([]));
    const user = renderPage('?ontology=o1&outcome=error&signal=slow_call&from=2026-12-01');
    expect(await screen.findByText('No answers match')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(query()).toEqual({ ontology: 'o1' });
    expect(await screen.findByText('No answers yet')).toBeInTheDocument();
  });
});

describe('filters', () => {
  it('writes each filter to the address and sends it to the API', async () => {
    const user = renderPage();
    await table();
    await choose(user, 'Outcome', 'Failed');
    await choose(user, 'Mode', 'Deep research');
    await choose(user, 'Rating', 'Not helpful');
    await choose(user, 'Signal', 'Query repaired');
    await user.type(screen.getByLabelText('From'), '2026-12-01');
    await user.type(screen.getByLabelText('To'), '2026-12-20');
    const expected = {
      outcome: 'error',
      mode: 'deep_research',
      rating: 'down',
      signal: 'repair_used',
      from: '2026-12-01',
      to: '2026-12-20',
    };
    await waitFor(() => expect(query()).toEqual({ ontology: 'o1', ...expected }));
    await waitFor(() => expect(lastQuery()).toEqual(['o1', { ...expected, page: 1, pageSize: 25 }]));
  });

  it('reads the filters from the address, and goes back to page 1 when one changes', async () => {
    vi.mocked(getOntologyDiagnostics).mockResolvedValue(list(rows, 60));
    const user = renderPage('?ontology=o1&outcome=error&page=2');
    await table();
    expect(lastQuery()[1]).toMatchObject({ outcome: 'error', page: 2 });
    expect(combo('Outcome')).toHaveTextContent('Failed');
    await choose(user, 'Outcome', 'Any');
    expect(query()).toEqual({ ontology: 'o1' });
  });

  it('ignores values it does not know', () => {
    expect(filtersFromParams(new URLSearchParams('outcome=nope&mode=x&rating=5&from=yesterday&to=2026-1-1'))).toEqual({
      outcome: undefined,
      mode: undefined,
      rating: undefined,
      signal: undefined,
      from: undefined,
      to: undefined,
    });
  });

  it('refuses a range that ends before it starts: field error, no request, no export', async () => {
    renderPage('?ontology=o1&from=2026-12-10&to=2026-12-09');
    expect(screen.getByLabelText('To')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('To')).toHaveAccessibleDescription('On or after the first day');
    expect(exportButton()).toBeDisabled();
    await waitFor(() => expect(getOntologies).toHaveBeenCalled());
    expect(getOntologyDiagnostics).not.toHaveBeenCalled();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('accepts a range of one day', async () => {
    renderPage('?ontology=o1&from=2026-12-10&to=2026-12-10');
    await table();
    expect(screen.getByLabelText('To')).toHaveAttribute('aria-invalid', 'false');
    expect(exportButton()).toBeEnabled();
  });
});

describe('pagination', () => {
  beforeEach(() => vi.mocked(getOntologyDiagnostics).mockResolvedValue(list(rows, 60)));

  it('moves between pages through the address', async () => {
    const user = renderPage();
    await table();
    await user.click(screen.getByRole('button', { name: 'Go to next page' }));
    await waitFor(() => expect(query()).toEqual({ ontology: 'o1', page: '2' }));
    expect(lastQuery()[1]).toMatchObject({ page: 2, pageSize: 25 });
    await user.click(await screen.findByRole('button', { name: 'Go to previous page' }));
    await waitFor(() => expect(query()).toEqual({ ontology: 'o1' }));
  });

  it('offers 25, 50 and 100 rows, never more', async () => {
    const user = renderPage('?ontology=o1&page=2');
    await table();
    await user.click(combo('Rows'));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['25', '50', '100']);
    await user.click(screen.getByRole('option', { name: '100' }));
    await waitFor(() => expect(query()).toEqual({ ontology: 'o1', pageSize: '100' }));
    await waitFor(() => expect(lastQuery()[1]).toMatchObject({ page: 1, pageSize: 100 }));
  });

  it('does not take a larger page size from the address', async () => {
    renderPage('?ontology=o1&pageSize=5000');
    await table();
    expect(lastQuery()[1]).toMatchObject({ pageSize: 25 });
  });

  it('goes back to the first page from a page past the end', async () => {
    vi.mocked(getOntologyDiagnostics).mockImplementation(async (_id, q) => (q?.page === 1 ? list() : list([], 2)));
    renderPage('?ontology=o1&page=9');
    await table();
    expect(query()).toEqual({ ontology: 'o1' });
    expect(screen.queryByText('No answers yet')).not.toBeInTheDocument();
  });
});

describe('downloading one answer', () => {
  it('downloads the row with the chosen level and format', async () => {
    const user = renderPage();
    const buttons = within(await table()).getAllByRole('button', { name: /^Download diagnostics, / });
    await user.click(buttons[1]);
    expect(screen.queryByRole('menuitem', { name: 'JSON Lines' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitemradio', { name: /Full/ }));
    expect(screen.getByTestId('diagnostics-full-warning')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'JSON' }));
    expect(downloadOntologyMessageDiagnostics).toHaveBeenCalledWith('o1', 'm2', 'json', 'full');
    expect(await screen.findByText('Diagnostics downloaded')).toBeInTheDocument();
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'one.json');
  });

  it('shows why it failed', async () => {
    vi.mocked(downloadOntologyMessageDiagnostics).mockRejectedValue(new Error('Too many downloads. Try again in 5 seconds.'));
    const user = renderPage();
    const [button] = within(await table()).getAllByRole('button', { name: /^Download diagnostics, / });
    await user.click(button);
    await user.click(screen.getByRole('menuitem', { name: 'Markdown' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 5 seconds.');
  });
});

describe('export', () => {
  async function exportAs(user: ReturnType<typeof userEvent.setup>, format: string) {
    await user.click(exportButton());
    await user.click(await screen.findByRole('menuitem', { name: format }));
  }

  it('exports the filtered set as JSON Lines, safe to share by default', async () => {
    const user = renderPage('?ontology=o1&outcome=error&page=2');
    await screen.findByText('Not helpful · review asked');
    await exportAs(user, 'JSON Lines');
    expect(exportOntologyDiagnostics).toHaveBeenCalledWith('o1', expect.objectContaining({ outcome: 'error' }), 'jsonl', 'shareable');
    expect(vi.mocked(exportOntologyDiagnostics).mock.calls[0][1]).not.toHaveProperty('page');
    expect(await screen.findByText('Diagnostics downloaded')).toBeInTheDocument();
    expect(screen.queryByText(/Exported the newest/)).not.toBeInTheDocument();
  });

  it.each([
    [{ truncated: true, count: 500, total: 1812 }, `Exported the newest 500 of ${(1812).toLocaleString()} answers.`],
    [{ truncated: true, count: null, total: null }, 'Exported the newest 500 answers only.'],
  ])('says when the file is truncated (%o), until closed', async (headers, text) => {
    vi.mocked(exportOntologyDiagnostics).mockResolvedValue(file(headers));
    const user = renderPage();
    await table();
    await exportAs(user, 'Markdown');
    const note = (await screen.findByText(text)).closest('[role="alert"]') as HTMLElement;
    await user.click(within(note).getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(text)).not.toBeInTheDocument();
  });

  it('shows why the export failed', async () => {
    vi.mocked(exportOntologyDiagnostics).mockRejectedValue(new Error('Diagnostics are not available here.'));
    const user = renderPage();
    await table();
    await exportAs(user, 'JSON Lines');
    expect(await screen.findByRole('alert')).toHaveTextContent('Diagnostics are not available here.');
    expect(saveBlob).not.toHaveBeenCalled();
  });
});
