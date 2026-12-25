import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { server } from '../../mocks/server';
import { AuthProvider } from '../../../contexts/AuthContext';
import { ProtectedRoute } from '../../../components/common/ProtectedRoute';
import { api } from '../../../services/api';
import { NETWORK_ERROR_MESSAGE, UNAVAILABLE_ERROR_MESSAGE } from '../../../services/http';

// A session that cannot be checked is not "signed out" (#815). The real AuthProvider.

function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/connections']}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<div>Sign-in page</div>} />
          <Route element={<ProtectedRoute />}>
            <Route path="/connections" element={<div>Connections page</div>} />
          </Route>
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

const TITLE = 'Your session could not be checked';

beforeEach(() => {
  api.setAccessToken(null);
  sessionStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  api.setAccessToken(null);
  vi.restoreAllMocks();
});

describe('ProtectedRoute: the session could not be checked', () => {
  it.each([
    ['no connection', () => HttpResponse.error(), NETWORK_ERROR_MESSAGE],
    ['a 503', () => new HttpResponse(null, { status: 503 }), UNAVAILABLE_ERROR_MESSAGE],
  ])('%s shows the sentence, and Retry opens the page', async (_name, answer, message) => {
    let down = true;
    server.use(
      http.post('*/api/auth/refresh', () =>
        down ? answer() : HttpResponse.json({ data: { accessToken: 'token', expiresIn: 900 } }),
      ),
    );
    const user = userEvent.setup();
    renderApp();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByText(TITLE)).toBeInTheDocument();
    expect(screen.queryByText('Sign-in page')).not.toBeInTheDocument();

    down = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Connections page')).toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });

  it('also when the user cannot be loaded after the refresh', async () => {
    server.use(http.get('*/api/auth/me', () => new HttpResponse(null, { status: 502 })));
    renderApp();
    expect(await screen.findByRole('alert')).toHaveTextContent(UNAVAILABLE_ERROR_MESSAGE);
    expect(screen.queryByText('Sign-in page')).not.toBeInTheDocument();
  });

  it.each([401, 403])('a refused refresh (%i) goes to the sign-in page', async (status) => {
    server.use(http.post('*/api/auth/refresh', () => new HttpResponse(null, { status })));
    renderApp();
    expect(await screen.findByText('Sign-in page')).toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });
});
