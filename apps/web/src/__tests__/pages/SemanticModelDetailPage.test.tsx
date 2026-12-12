import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import SemanticModelDetailPage from '../../pages/SemanticModelDetailPage';
import { ConfirmProvider } from '../../ui';

const mockNavigate = vi.fn();
let mockCanDelete = true;

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ id: 'model-1' }),
  };
});

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (perm: string) => perm !== 'semantic_models:delete' || mockCanDelete,
  }),
}));

// The page asks through useConfirm(), which App.tsx provides above the shell.
function renderPage() {
  return render(
    <ConfirmProvider>
      <SemanticModelDetailPage />
    </ConfirmProvider>,
  );
}

describe('SemanticModelDetailPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanDelete = true;
  });

  it('shows a loading skeleton, then the model name, status and back link', async () => {
    renderPage();

    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();

    expect(await screen.findByRole('heading', { level: 1, name: 'Test Semantic Model' })).toBeInTheDocument();
    expect(screen.getByText('Test semantic model description')).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /semantic models/i })).toHaveAttribute('href', '/semantic-models');
  });

  it('offers Export YAML and Delete actions', async () => {
    renderPage();

    expect(await screen.findByRole('button', { name: /export yaml/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^delete$/i })).toBeInTheDocument();
  });

  it('hides Delete without the delete permission', async () => {
    mockCanDelete = false;
    renderPage();

    await screen.findByRole('button', { name: /export yaml/i });
    expect(screen.queryByRole('button', { name: /^delete$/i })).not.toBeInTheDocument();
  });

  it('deletes after confirmation and returns to the list', async () => {
    const user = userEvent.setup();
    let deleted = false;
    server.use(
      http.delete('*/api/semantic-models/model-1', () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderPage();

    await user.click(await screen.findByRole('button', { name: /^delete$/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete semantic model')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(deleted).toBe(true);
      expect(mockNavigate).toHaveBeenCalledWith('/semantic-models');
    });
  });

  it('does not delete when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    let deleted = false;
    server.use(
      http.delete('*/api/semantic-models/model-1', () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderPage();

    await user.click(await screen.findByRole('button', { name: /^delete$/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleted).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('shows an error banner with Retry when the model fails to load', async () => {
    server.use(
      http.get('*/api/semantic-models/model-1', () =>
        HttpResponse.json({ message: 'Boom' }, { status: 500 }),
      ),
    );
    renderPage();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /semantic models/i })).toBeInTheDocument();
  });

  it('collapses the actions into a More menu on a phone', async () => {
    const restore = mockViewportWidth(390);
    try {
      const user = userEvent.setup();
      renderPage();

      await screen.findByRole('heading', { level: 1, name: 'Test Semantic Model' });
      expect(screen.queryByRole('button', { name: /export yaml/i })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'More' }));
      expect(screen.getByRole('menuitem', { name: /export yaml/i })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /delete/i })).toBeInTheDocument();
    } finally {
      restore();
    }
  });
});
