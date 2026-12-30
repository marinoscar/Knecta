// AI models in the access review (#1392): no owner, and the default model is everyone's whatever its grants say.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

import { mockAdminUser, render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import AccessReviewPage from '../../../../pages/admin/AccessReviewPage';
import { deleteGrant, getSharing, putGrant, type AccessGrant, type SharingState } from '../../../../services/access';
import { downloadAccessReview, getAccessReview, type AccessReviewRow } from '../../../../services/accessReview';
import { api } from '../../../../services/api';

vi.mock('../../../../services/accessReview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../services/accessReview')>()),
  getAccessReview: vi.fn(),
  downloadAccessReview: vi.fn(),
}));
vi.mock('../../../../services/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../services/access')>()),
  getSharing: vi.fn(),
  putGrant: vi.fn(),
  deleteGrant: vi.fn(),
}));
vi.mock('../../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

const modelers: AccessGrant = { id: 'g1', subject: { kind: 'group', id: 'modelers', name: 'Data modelers', detail: 2 }, level: 'use' };

/** What the server has: the default model and one shared with a group. */
let models: Array<{ id: string; name: string; isDefault: boolean; everyone: 'use' | null; grants: AccessGrant[] }>;
const modelOf = (id: string) => models.find((m) => m.id === id)!;
const rowOf = ({ id, name, isDefault, everyone, grants }: (typeof models)[number]): AccessReviewRow => ({
  type: 'ai_model', id, name, owner: null, everyone: isDefault ? 'use' : everyone, grants, grantCount: grants.length, peopleCount: isDefault || everyone ? 6 : grants.length * 2,
});
const sharingOf = ({ isDefault, everyone, grants }: (typeof models)[number]): SharingState => ({
  owner: null, myLevel: 'owner', canShare: true, isDefault, everyone, everyoneGrantId: everyone && 'g-everyone', grants,
});

beforeEach(() => {
  vi.clearAllMocks();
  models = [
    { id: 'm1', name: 'Claude Sonnet', isDefault: true, everyone: null, grants: [modelers] },
    { id: 'm2', name: 'Claude Opus', isDefault: false, everyone: null, grants: [modelers] },
  ];
  vi.spyOn(api, 'get').mockResolvedValue({ version: 1, access: { publicChatLinks: { enabled: false }, contributorsCreateConnections: false } });
  vi.mocked(getAccessReview).mockImplementation(async () => ({ items: models.map(rowOf), total: models.length, page: 1, pageSize: 20, totalPages: 1 }));
  vi.mocked(getSharing).mockImplementation(async (_type, id) => sharingOf(modelOf(id)));
  vi.mocked(putGrant).mockImplementation(async (_type, id) => {
    modelOf(id).everyone = 'use';
    return sharingOf(modelOf(id));
  });
  vi.mocked(deleteGrant).mockImplementation(async (_type, id, grantId) => {
    modelOf(id).grants = modelOf(id).grants.filter((g) => g.id !== grantId);
  });
});

const open = (search = '') => render(<AccessReviewPage />, { wrapperOptions: { user: mockAdminUser, route: `/admin/settings/access-review${search}` } });
const table = () => screen.findByRole('table', { name: 'Access review' });
const tableRow = async (name: string) => within(within(await table()).getByText(name, { selector: 'p' }).closest('tr')!);
const waysOf = async (name: string) => (await tableRow(name)).queryAllByRole('listitem').map((li) => li.textContent);

async function share(name: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: `Manage ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: 'Share' }));
  await screen.findByRole('dialog', { name: `Who can use ${name}?` });
  return user;
}

it('shows an AI model without an owner; the default model is everyone\'s', async () => {
  open('?type=ai_model');
  const opus = await tableRow('Claude Opus');
  expect(opus.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Claude Opus', 'AI model', '-', 'Data modelers · Can use', '2', 'Manage']);
  expect(await waysOf('Claude Sonnet')).toEqual(['Everyone · Can use', 'Data modelers · Can use']);
  expect(screen.queryByText('No owner')).toBeNull();
  // A model has no page of its own
  expect(within(await table()).queryByRole('link')).toBeNull();
  expect(screen.getByRole('combobox', { name: 'Type' })).toHaveTextContent('AI model');
  expect(vi.mocked(getAccessReview).mock.calls[0][0]).toMatchObject({ type: 'ai_model' });
});

it('is a card with its type alone on a phone', async () => {
  const restore = mockViewportWidth(390);
  try {
    open();
    const list = within(await screen.findByRole('list', { name: 'Access review' }));
    expect(list.getAllByText('AI model')).toHaveLength(2);
    expect(list.getByText('Everyone')).toBeInTheDocument();
    expect(list.getByRole('button', { name: 'Manage Claude Opus' })).toBeInTheDocument();
  } finally {
    restore();
  }
});

it('offers Share and no change of owner', async () => {
  open();
  await userEvent.click(await screen.findByRole('button', { name: 'Manage Claude Opus' }));
  expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Share']);
});

it('exports with the type of the list', async () => {
  vi.mocked(downloadAccessReview).mockResolvedValue({ blob: new Blob(['x']), filename: 'knecta-access.csv', truncated: false, count: 2, total: 2 });
  open('?type=ai_model');
  await userEvent.click(await screen.findByRole('button', { name: 'Export' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /^CSV/ }));
  await waitFor(() => expect(downloadAccessReview).toHaveBeenCalledWith(expect.objectContaining({ type: 'ai_model' }), 'csv'));
});

it('follows a change in the Share dialog', async () => {
  open();
  const user = await share('Claude Opus');
  await user.click(screen.getByRole('button', { name: 'Remove Data modelers' }));
  await screen.findByText('Data modelers no longer has access');
  await user.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await tableRow('Claude Opus')).getByText('Private')).toBeInTheDocument();

  await share('Claude Opus');
  await user.click(await screen.findByRole('combobox', { name: 'Access of everyone else' }));
  await user.click(await screen.findByRole('option', { name: 'Can use' }));
  await user.click(await screen.findByRole('button', { name: 'Share with everyone' }));
  await screen.findByText('Everyone else: Can use');
  expect(putGrant).toHaveBeenCalledWith('ai_model', 'm2', { kind: 'everyone' }, 'use');
  // The question that was open over the dialog is gone first
  await user.click(await screen.findByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await waysOf('Claude Opus')).toEqual(['Everyone · Can use']);
});

it('keeps the default model at "Everyone" when its last grant is removed', async () => {
  open();
  const user = await share('Claude Sonnet');
  await screen.findByText(/^This is the default model, so everyone can use it now\./);
  await user.click(screen.getByRole('button', { name: 'Remove Data modelers' }));
  await screen.findByText('Data modelers no longer has access');
  await user.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await waysOf('Claude Sonnet')).toEqual(['Everyone · Can use']);
  expect((await tableRow('Claude Sonnet')).queryByText('Private')).toBeNull();
});
