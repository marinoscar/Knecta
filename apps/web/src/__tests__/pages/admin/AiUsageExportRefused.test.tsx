// A refused export on the AI usage page, with the real download (#996): the
// API's 429 becomes the sentence the page shows.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render, mockAdminUser } from '../../utils/test-utils';
import { budgetOf, summaryOf } from '../../components/ai-usage/fixtures';

vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));
vi.mock('../../../components/ai-usage/TokensPerDayBars', () => ({ default: () => null }));

import AiUsagePage from '../../../pages/admin/AiUsagePage';
import { saveBlob } from '../../../utils/saveBlob';

afterEach(() => vi.clearAllMocks());

describe('AiUsagePage, a refused export', () => {
  it('shows what the API said about a 429, and saves nothing', async () => {
    server.use(
      http.get('*/api/ai-usage/summary', () => HttpResponse.json({ data: summaryOf() })),
      http.get('*/api/ai-usage/users', () => HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 25, totalPages: 0 } })),
      http.get('*/api/ai-usage/me/budget', () => HttpResponse.json({ data: budgetOf() })),
      http.get('*/api/ai-usage/export', () =>
        HttpResponse.json({ code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' }, { status: 429 }),
      ),
    );
    render(<AiUsagePage />, { wrapperOptions: { route: '/admin/settings/ai-usage', user: { ...mockAdminUser, permissions: ['ai_usage:read'] } } });
    const user = userEvent.setup();
    await screen.findByText('Total tokens');
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByText('Too many exports; try again later')).toBeInTheDocument();
    expect(saveBlob).not.toHaveBeenCalled();
  });
});
