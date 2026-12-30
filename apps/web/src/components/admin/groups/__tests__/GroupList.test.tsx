import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockAdminUser, render } from '../../../../__tests__/utils/test-utils';
import { searchPeople } from '../../../../services/access';
import { createGroup, deleteGroup, getGroup, getGroups, setGroupMembers, updateGroup, type GroupRow } from '../../../../services/groups';
import { GroupList } from '../GroupList';

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-router-dom')>()), useNavigate: () => navigate }));
vi.mock('../../../../services/groups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../services/groups')>()),
  getGroups: vi.fn(),
  getGroup: vi.fn(),
  createGroup: vi.fn(),
  updateGroup: vi.fn(),
  setGroupMembers: vi.fn(),
  deleteGroup: vi.fn(),
}));
vi.mock('../../../../services/access', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../../services/access')>()), searchPeople: vi.fn() }));

const GROUP_ID = '7a000000-0000-4000-8000-000000000001';
const analysts: GroupRow = {
  id: GROUP_ID,
  name: 'Finance analysts',
  description: 'Ask about revenue, costs and invoices',
  memberCount: 7,
  members: ['Sofía Ramírez', 'Lucía Herrera'].map((displayName, i) => ({ id: `m${i}`, displayName })),
  grantCount: 3,
};
const operations: GroupRow = { id: 'g2', name: 'Operations', description: null, memberCount: 1, members: [{ id: 'd', displayName: 'Diego Morales' }], grantCount: 0 };
const pageOf = (items: GroupRow[], total = items.length) => ({ items, total, page: 1, pageSize: 20, totalPages: Math.ceil(total / 20) });
const sofia = { kind: 'user' as const, id: 'sofia', name: 'Sofía Ramírez', detail: 'sofia.ramirez@example.com' };
const diego = { kind: 'user' as const, id: 'diego', name: 'Diego Morales', detail: 'diego.morales@example.com' };

async function open(user = mockAdminUser) {
  render(<GroupList />, { wrapperOptions: { user } });
  await screen.findByRole('table', { name: 'Groups' });
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getGroups).mockResolvedValue(pageOf([analysts, operations]));
  vi.mocked(searchPeople).mockResolvedValue([sofia, diego]);
  vi.mocked(createGroup).mockResolvedValue(analysts);
  vi.mocked(updateGroup).mockResolvedValue(analysts);
  vi.mocked(setGroupMembers).mockResolvedValue(analysts);
  vi.mocked(deleteGroup).mockResolvedValue(undefined);
  vi.mocked(getGroup).mockResolvedValue({
    id: GROUP_ID,
    name: analysts.name,
    description: analysts.description,
    members: [
      { id: 'sofia', displayName: 'Sofía Ramírez', email: 'sofia.ramirez@example.com', role: 'contributor', isActive: true },
      { id: 'lucia', displayName: 'Lucía Herrera', email: 'lucia.herrera@example.com', role: 'viewer', isActive: false },
    ],
  });
});

describe('GroupList', () => {
  it('lists the groups with their members, and how many more there are', async () => {
    await open();
    const row = screen.getByText('Finance analysts').closest('tr')!;
    expect(within(row).getByText('Ask about revenue, costs and invoices')).toBeInTheDocument();
    expect(within(row).getByText('7 people')).toBeInTheDocument();
    expect(within(row).getByText('Sofía Ramírez, Lucía Herrera, 5 more')).toBeInTheDocument();
    expect(screen.getByText('1 person')).toBeInTheDocument();
  });

  it('searches by name, and says when nothing matches', async () => {
    const user = await open();
    vi.mocked(getGroups).mockResolvedValue(pageOf([]));
    await user.type(screen.getByRole('searchbox', { name: 'Search by name' }), 'legal');
    expect(await screen.findByText('No groups match your search')).toBeInTheDocument();
    expect(getGroups).toHaveBeenLastCalledWith({ q: 'legal', page: 1, pageSize: 20 }, expect.anything());
  });

  it('asks for the next page', async () => {
    vi.mocked(getGroups).mockResolvedValue(pageOf([analysts], 45));
    const user = await open();
    await user.click(screen.getByRole('button', { name: /next page/i }));
    await waitFor(() => expect(getGroups).toHaveBeenLastCalledWith({ q: '', page: 2, pageSize: 20 }, expect.anything()));
  });

  it('creates a group with people found by name', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'New group' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New group' }));
    const create = dialog.getByRole('button', { name: 'Create group' });
    expect(create).toBeDisabled();
    await user.type(dialog.getByRole('textbox', { name: /^Name/ }), ' Data modelers ');
    const members = dialog.getByRole('combobox', { name: 'Members' });
    await user.type(members, 'so');
    await user.click(await screen.findByRole('option', { name: /Sofía Ramírez/ }));
    await user.type(members, 'so');
    // Who is a member already is not offered again
    await user.click(await screen.findByRole('option', { name: /Diego Morales/ }));
    expect(screen.queryByRole('option', { name: /Sofía Ramírez/ })).toBeNull();
    await user.click(create);
    expect(createGroup).toHaveBeenCalledWith({ name: 'Data modelers', description: null, memberIds: ['sofia', 'diego'] });
    expect(await screen.findByText('Group “Data modelers” created')).toBeInTheDocument();
    expect(getGroups).toHaveBeenCalledTimes(2);
  });

  it('keeps the dialog open with the reason when a name is taken', async () => {
    vi.mocked(createGroup).mockRejectedValue(new Error('A group with this name exists already. Choose another name.'));
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'New group' }));
    await user.type(await screen.findByRole('textbox', { name: /^Name/ }), 'Operations');
    await user.click(screen.getByRole('button', { name: 'Create group' }));
    expect(await screen.findByText('A group with this name exists already. Choose another name.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create group' })).toBeEnabled();
  });

  it('reads all members before an edit, and saves only what changed', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Edit Finance analysts' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit group “Finance analysts”' }));
    expect(await dialog.findByText('Lucía Herrera (disabled)')).toBeInTheDocument();
    await user.type(dialog.getByRole('combobox', { name: 'Members' }), 'di');
    await user.click(await screen.findByRole('option', { name: /Diego Morales/ }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(setGroupMembers).toHaveBeenCalledWith(GROUP_ID, ['sofia', 'lucia', 'diego']));
    expect(updateGroup).not.toHaveBeenCalled();
  });

  it('saves a new description without touching the members', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Edit Finance analysts' }));
    const description = await screen.findByRole('textbox', { name: 'Description (optional)' });
    await user.clear(description);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateGroup).toHaveBeenCalledWith(GROUP_ID, { name: 'Finance analysts', description: null }));
    expect(setGroupMembers).not.toHaveBeenCalled();
  });

  it('says how many items lose the group before it is deleted', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Delete Finance analysts' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/3 items are shared with this group\. They lose this group/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteGroup).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete Finance analysts' }));
    await user.click(await screen.findByRole('button', { name: 'Delete group' }));
    await waitFor(() => expect(deleteGroup).toHaveBeenCalledWith(GROUP_ID));
    expect(await screen.findByText('Group “Finance analysts” deleted')).toBeInTheDocument();
  });

  it('leads from the question to what is shared with the group', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Delete Finance analysts' }));
    await user.click(await screen.findByRole('button', { name: 'Open the access review' }));
    expect(navigate).toHaveBeenCalledWith(`/admin/settings/access-review?subjectKind=group&subjectId=${GROUP_ID}`);
    expect(deleteGroup).not.toHaveBeenCalled();
  });

  it('says so when nothing is shared with the group', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Delete Operations' }));
    expect(await screen.findByText('Nothing is shared with this group. The people in it stay.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open the access review' })).toBeNull();
  });

  it('offers no change without users:write', async () => {
    await open({ ...mockAdminUser, roles: [{ name: 'auditor' }], permissions: ['users:read'] });
    expect(screen.queryByRole('button', { name: /New group|Edit|Delete/ })).toBeNull();
  });

  it('offers a retry when the list does not load', async () => {
    vi.mocked(getGroups).mockRejectedValueOnce(new Error('The server did not answer.'));
    render(<GroupList />, { wrapperOptions: { user: mockAdminUser } });
    expect(await screen.findByText('The server did not answer.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(await screen.findByText('Finance analysts')).toBeInTheDocument();
  });
});
