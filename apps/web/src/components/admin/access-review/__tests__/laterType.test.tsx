// A kind of item that is added later is one entry of KINDS: the filter, the
// label, the owner column and the Manage menu follow it.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { mockAdminUser, render } from '../../../../__tests__/utils/test-utils';
import AccessReviewPage from '../../../../pages/admin/AccessReviewPage';
import { api } from '../../../../services/api';
import { getAccessReview, type AccessReviewRow } from '../../../../services/accessReview';

vi.mock('../../../access/ShareDialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/ShareDialog')>();
  Object.assign(actual.KINDS, { ai_model: { title: 'AI model', levels: ['use'], owned: false, note: 'People can pick this model.' } });
  return actual;
});
vi.mock('../../../../services/accessReview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../services/accessReview')>()),
  getAccessReview: vi.fn(),
}));

it('shows a type without an owner, and does not offer to change one', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ version: 1, access: { publicChatLinks: { enabled: false }, contributorsCreateConnections: false } });
  const model = { type: 'ai_model', id: 'm1', name: 'Large model', owner: null, everyone: 'use', grants: [], grantCount: 0, peopleCount: 6 } as unknown as AccessReviewRow;
  vi.mocked(getAccessReview).mockResolvedValue({ items: [model], total: 1, page: 1, pageSize: 20, totalPages: 1 });
  render(<AccessReviewPage />, { wrapperOptions: { user: mockAdminUser, route: '/admin/settings/access-review?type=ai_model' } });

  const table = within(await screen.findByRole('table', { name: 'Access review' }));
  expect(table.getByText('AI model')).toBeInTheDocument();
  expect(table.queryByText('No owner')).toBeNull();
  expect(vi.mocked(getAccessReview).mock.calls[0][0]).toMatchObject({ type: 'ai_model' });
  await userEvent.click(screen.getByRole('button', { name: 'Manage Large model' }));
  expect(await screen.findByRole('menuitem', { name: 'Share' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Change owner' })).toBeNull();
});
