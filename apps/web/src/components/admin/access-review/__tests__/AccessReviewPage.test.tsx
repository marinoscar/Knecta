import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockAdminUser, render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import AccessReviewPage from '../../../../pages/admin/AccessReviewPage';
import { changeOwner, getSharing, getSubject, searchActivePeople, searchPeople, searchSubjects } from '../../../../services/access';
import { downloadAccessReview, getAccessReview, type AccessReviewRow } from '../../../../services/accessReview';
import { api } from '../../../../services/api';
import { saveBlob } from '../../../../utils/saveBlob';

vi.mock('../../../../services/accessReview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../services/accessReview')>()),
  getAccessReview: vi.fn(),
  downloadAccessReview: vi.fn(),
}));
vi.mock('../../../../services/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../services/access')>()),
  changeOwner: vi.fn(),
  getSharing: vi.fn(),
  getSubject: vi.fn(),
  searchActivePeople: vi.fn(),
  searchPeople: vi.fn(),
  searchSubjects: vi.fn(),
}));
vi.mock('../../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

const MARIA = '5a000000-0000-4000-8000-000000000001';
const ANALYSTS = '7a000000-0000-4000-8000-000000000001';
const maria = { kind: 'user' as const, id: MARIA, name: 'María López', detail: 'maria.lopez@example.com' };
const andres = { kind: 'user' as const, id: '5a000000-0000-4000-8000-000000000002', name: 'Andrés Vega', detail: 'andres.vega@example.com' };
const analysts = { kind: 'group' as const, id: ANALYSTS, name: 'Finance analysts', detail: 2 };
const row = (over: Partial<AccessReviewRow>): AccessReviewRow => ({
  type: 'ontology',
  id: 'o1',
  name: 'Finance',
  owner: { id: MARIA, displayName: 'María López' },
  everyone: null,
  grants: [{ id: 'g1', subject: analysts, level: 'use' }],
  grantCount: 1,
  peopleCount: 3,
  ...over,
});
const ROWS = [
  row({}),
  row({ id: 'o2', name: 'Sales', everyone: 'use', grants: [], grantCount: 0, peopleCount: 1 }),
  row({ type: 'semantic_model', id: 's1', name: 'Finance model', owner: null, grantCount: 7, grants: [{ id: 'g2', subject: andres, level: 'edit' }] }),
  row({ type: 'connection', id: 'c1', name: 'Finance warehouse', grants: [], grantCount: 0, peopleCount: 1 }),
];
const pageOf = (items: AccessReviewRow[], total = items.length) => ({ items, total, page: 1, pageSize: 20, totalPages: Math.ceil(total / 20) });
const settings = (access = { publicChatLinks: { enabled: false }, contributorsCreateConnections: false }) => ({ version: 4, access });

const Where = () => <output data-testid="address">{useLocation().search}</output>;
const address = () => new URLSearchParams(screen.getByTestId('address').textContent ?? '');

async function open(search = '', user = mockAdminUser) {
  render(
    <>
      <AccessReviewPage />
      <Where />
    </>,
    { wrapperOptions: { user, route: `/admin/settings/access-review${search}` } },
  );
  await screen.findByRole('list', { name: 'Access review' }).catch(() => screen.findByRole('table', { name: 'Access review' }));
  return userEvent.setup();
}
const table = () => screen.getByRole('table', { name: 'Access review' });
const rowOf = (name: string) => within(table()).getByText(name, { selector: 'p' }).closest('tr')!;
const lastAsked = () => vi.mocked(getAccessReview).mock.lastCall![0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAccessReview).mockResolvedValue(pageOf(ROWS));
  vi.mocked(getSubject).mockImplementation(async ({ kind }) => ({ subject: kind === 'group' ? analysts : maria, active: true }));
  vi.mocked(searchSubjects).mockResolvedValue([andres, analysts]);
  vi.mocked(searchPeople).mockResolvedValue([maria]);
  vi.mocked(searchActivePeople).mockResolvedValue([maria, andres]);
  vi.spyOn(api, 'get').mockResolvedValue(settings());
  vi.spyOn(api, 'patch').mockResolvedValue(settings());
});

describe('the list', () => {
  it('shows type, owner, who has access and how many people', async () => {
    await open();
    const finance = within(rowOf('Finance'));
    for (const text of ['Ontology', 'María López', '3']) expect(finance.getByText(text)).toBeInTheDocument();
    expect(finance.getByRole('listitem')).toHaveTextContent('Finance analysts · Can use');
    expect(within(rowOf('Sales')).getByRole('listitem')).toHaveTextContent('Everyone · Can use');
    expect(within(rowOf('Finance model')).getByText('No owner')).toBeInTheDocument();
    expect(within(rowOf('Finance model')).getByText('and 6 more')).toBeInTheDocument();
    expect(within(rowOf('Finance warehouse')).getByText('Private')).toBeInTheDocument();
    expect(screen.getByText('Administrators reach everything, so they are not counted here.')).toBeInTheDocument();
  });

  it('is a stack of cards on a phone', async () => {
    const restore = mockViewportWidth(390);
    await open();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByText('Ontology · María López')).toHaveLength(2);
    expect(screen.getAllByText('3 people').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Manage Finance' })).toBeInTheDocument();
    restore();
  });
});

describe('the filters', () => {
  it('are read from the address, with the names of the people in it', async () => {
    await open(`?q=fin&type=connection&ownerId=${MARIA}&subjectKind=group&subjectId=${ANALYSTS}&shared=some&page=2`);
    expect(vi.mocked(getAccessReview).mock.calls[0][0]).toEqual({
      q: 'fin', type: 'connection', ownerId: MARIA, subjectKind: 'group', subjectId: ANALYSTS, shared: 'some', page: 2, pageSize: 20,
    });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveValue('María López'));
    expect(screen.getByRole('combobox', { name: 'Who can reach it' })).toHaveValue('Finance analysts');
    expect(screen.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('fin');
  });

  it('leaves out of the request what the API would refuse', async () => {
    await open('?type=chat&ownerId=me&subjectKind=user&subjectId=1&shared=maybe&page=-3');
    expect(lastAsked()).toEqual({ page: 1, pageSize: 20 });
  });

  it('go to the address and back to the first page', async () => {
    const user = await open('?page=3');
    await user.type(screen.getByRole('searchbox', { name: 'Search by name' }), 'sales');
    await waitFor(() => expect(address().get('q')).toBe('sales'));
    expect(address().has('page')).toBe(false);
    await user.click(screen.getByRole('combobox', { name: 'Type' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['All types', 'Connection', 'Semantic model', 'Ontology', 'AI model']);
    await user.click(screen.getByRole('option', { name: 'Semantic model' }));
    await waitFor(() => expect(lastAsked()).toEqual({ q: 'sales', type: 'semantic_model', page: 1, pageSize: 20 }));
    await user.click(screen.getByRole('combobox', { name: 'Shared' }));
    await user.click(screen.getByRole('option', { name: 'With everyone' }));
    await waitFor(() => expect(lastAsked()).toMatchObject({ shared: 'everyone' }));
  });

  it('finds what nobody owns, and what a person owns', async () => {
    const user = await open();
    const owner = screen.getByRole('combobox', { name: 'Owner' });
    await user.click(owner);
    await user.click(await screen.findByRole('option', { name: /No owner/ }));
    await waitFor(() => expect(lastAsked()).toMatchObject({ ownerId: 'none' }));
    await user.clear(owner);
    await user.type(owner, 'mar');
    await user.click(await screen.findByRole('option', { name: /María López/ }));
    await waitFor(() => expect(lastAsked()).toMatchObject({ ownerId: MARIA }));
    expect(getSubject).not.toHaveBeenCalled();
  });

  it('finds what a person or group can reach', async () => {
    const user = await open();
    await user.type(screen.getByRole('combobox', { name: 'Who can reach it' }), 'fin');
    await user.click(await screen.findByRole('option', { name: /Finance analysts/ }));
    await waitFor(() => expect(lastAsked()).toMatchObject({ subjectKind: 'group', subjectId: ANALYSTS }));
    expect(address().get('subjectId')).toBe(ANALYSTS);
  });

  it('ask nothing when a chosen one is opened, and take another typed over it', async () => {
    const user = await open(`?ownerId=${MARIA}&subjectKind=group&subjectId=${ANALYSTS}`);
    const owner = screen.getByRole('combobox', { name: 'Owner' });
    const reach = screen.getByRole('combobox', { name: 'Who can reach it' });
    await waitFor(() => expect(owner).toHaveValue('María López'));
    await waitFor(() => expect(reach).toHaveValue('Finance analysts'));

    // A click selects the whole name, so what is typed next goes over it
    await user.click(owner);
    await user.click(reach);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(searchPeople).not.toHaveBeenCalled();
    expect(searchSubjects).not.toHaveBeenCalled();

    await user.keyboard('and');
    await user.click(await screen.findByRole('option', { name: /Andrés Vega/ }));
    await waitFor(() => expect(address().get('subjectId')).toBe(andres.id));
    expect(reach).toHaveValue('Andrés Vega');

    vi.mocked(searchPeople).mockResolvedValue([andres]);
    await user.click(owner);
    await user.keyboard('and');
    await screen.findByRole('option', { name: /Andrés Vega/ });
    await user.tab();
    expect(owner).toHaveValue('María López');
    expect(address().get('ownerId')).toBe(MARIA);
    await user.click(owner);
    await user.keyboard('and');
    await user.click(await screen.findByRole('option', { name: /Andrés Vega/ }));
    await waitFor(() => expect(address().get('ownerId')).toBe(andres.id));
  });

  it('can be cleared together when nothing matches', async () => {
    vi.mocked(getAccessReview).mockImplementation(async ({ q }) => (q ? pageOf([]) : pageOf(ROWS)));
    render(<AccessReviewPage />, { wrapperOptions: { user: mockAdminUser, route: '/admin/settings/access-review?q=nothing' } });
    expect(await screen.findByText('Nothing matches these filters')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('table', { name: 'Access review' })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('');
  });

  it('says that a disabled person reaches nothing', async () => {
    vi.mocked(getAccessReview).mockResolvedValue(pageOf([]));
    vi.mocked(getSubject).mockResolvedValue({ subject: maria, active: false });
    render(<AccessReviewPage />, { wrapperOptions: { user: mockAdminUser, route: `/admin/settings/access-review?subjectKind=user&subjectId=${MARIA}` } });
    expect(await screen.findByText('María López is disabled')).toBeInTheDocument();
  });

  it('keeps the page in the address, and leaves a page that is gone', async () => {
    vi.mocked(getAccessReview).mockImplementation(async ({ page }) => (page > 3 ? { ...pageOf([], 45), page } : { ...pageOf(ROWS, 45), page }));
    const user = await open('?page=9');
    await waitFor(() => expect(address().get('page')).toBe('3'));
    await user.click(await screen.findByRole('button', { name: /previous page/i }));
    await waitFor(() => expect(address().get('page')).toBe('2'));
  });
});

describe('Manage', () => {
  it('opens the Share dialog of the item', async () => {
    vi.mocked(getSharing).mockResolvedValue({ owner: null, myLevel: 'owner', canShare: true, everyone: null, everyoneGrantId: null, grants: [] });
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Manage Finance warehouse' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Share' }));
    expect(await screen.findByRole('dialog', { name: 'Share connection “Finance warehouse”' })).toBeInTheDocument();
    expect(getSharing).toHaveBeenCalledWith('connection', 'c1');
  });

  it('changes the owner, and does not offer the one it has', async () => {
    vi.mocked(changeOwner).mockResolvedValue({ owner: null, myLevel: 'owner', canShare: true });
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Manage Finance' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Change owner' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Change the owner of “Finance”?' }));
    expect(dialog.getByText('The current owner is María López.')).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Change owner' })).toBeDisabled();
    await user.type(dialog.getByRole('combobox', { name: 'New owner' }), 'an');
    await user.click(await screen.findByRole('option', { name: /Andrés Vega/ }));
    await user.click(dialog.getByRole('button', { name: 'Change owner' }));
    expect(changeOwner).toHaveBeenCalledWith('ontology', 'o1', andres.id);
    expect(await screen.findByText('Andrés Vega now owns “Finance”')).toBeInTheDocument();
    expect(getAccessReview).toHaveBeenCalledTimes(2);
  });

  it('takes another new owner typed over the first one', async () => {
    vi.mocked(changeOwner).mockResolvedValue({ owner: null, myLevel: 'owner', canShare: true });
    const luis = { ...andres, id: '5a000000-0000-4000-8000-000000000003', name: 'Luis Rojas', detail: 'luis.rojas@example.com' };
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Manage Finance' }));
    await user.click(await screen.findByRole('menuitem', { name: /owner/i }));
    const field = await screen.findByRole<HTMLInputElement>('combobox', { name: 'New owner' });
    await user.type(field, 'an');
    await user.click(await screen.findByRole('option', { name: /Andrés Vega/ }));
    vi.mocked(searchActivePeople).mockResolvedValue([luis]);
    await user.type(field, 'lui', { initialSelectionStart: 0, initialSelectionEnd: field.value.length });
    await user.click(await screen.findByRole('option', { name: /Luis Rojas/ }));
    await user.click(screen.getByRole('button', { name: 'Change owner' }));
    await waitFor(() => expect(changeOwner).toHaveBeenCalledWith('ontology', 'o1', luis.id));
  });

  it('says why a person cannot own it, and stays open', async () => {
    vi.mocked(changeOwner).mockRejectedValue(new Error('This person cannot own it.'));
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Manage Finance' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Change owner' }));
    await user.type(await screen.findByRole('combobox', { name: 'New owner' }), 'an');
    await user.click(await screen.findByRole('option', { name: /Andrés Vega/ }));
    await user.click(screen.getByRole('button', { name: 'Change owner' }));
    expect(await screen.findByText('This person cannot own it.')).toBeInTheDocument();
  });
});

describe('Export', () => {
  const file = { blob: new Blob(['x']), filename: 'knecta-access.csv', truncated: false, count: 4, total: 4 };

  it.each([['CSV', 'csv'], ['Excel', 'xlsx']] as const)('downloads %s with the filters of the list', async (label, format) => {
    vi.mocked(downloadAccessReview).mockResolvedValue(file);
    const user = await open('?shared=everyone');
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitem', { name: new RegExp(`^${label}`) }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(file.blob, file.filename));
    expect(downloadAccessReview).toHaveBeenCalledWith(expect.objectContaining({ shared: 'everyone' }), format);
    expect(screen.queryByText(/The file holds only/)).toBeNull();
  });

  it('says when the file was cut', async () => {
    vi.mocked(downloadAccessReview).mockResolvedValue({ ...file, truncated: true, count: 100_000, total: 123_456 });
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitem', { name: /^CSV/ }));
    expect(await screen.findByText(/only the first 100,000 of 123,456 rows/)).toBeInTheDocument();
  });
});

describe('the switches', () => {
  const PUBLIC = 'Public chat links';
  const CONNECTIONS = 'Contributors can create connections';

  it('warns that Knecta connects to addresses Contributors choose, before it is turned on', async () => {
    const user = await open();
    await user.click(await screen.findByRole('checkbox', { name: CONNECTIONS }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Let Contributors create connections?' }));
    expect(dialog.getByText(/server then connects to the addresses they choose/)).toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/system-settings', { access: { contributorsCreateConnections: true } }, expect.anything()));
  });

  it('says that turning public links off closes them and deletes nothing', async () => {
    vi.mocked(api.get).mockResolvedValue(settings({ publicChatLinks: { enabled: true }, contributorsCreateConnections: true }));
    const user = await open();
    await user.click(await screen.findByRole('checkbox', { name: PUBLIC }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Turn off public chat links?' }));
    expect(dialog.getByText(/stops working at once.*Nothing is deleted/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.patch).not.toHaveBeenCalled();
    await user.click(screen.getByRole('checkbox', { name: PUBLIC }));
    await user.click(await screen.findByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/system-settings', { access: { publicChatLinks: { enabled: false } } }, expect.anything()));
  });

  it('can be read but not changed without system_settings:write', async () => {
    await open('', { ...mockAdminUser, permissions: mockAdminUser.permissions.filter((p) => p !== 'system_settings:write') });
    expect(await screen.findByRole('checkbox', { name: PUBLIC })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: CONNECTIONS })).toBeDisabled();
  });
});
