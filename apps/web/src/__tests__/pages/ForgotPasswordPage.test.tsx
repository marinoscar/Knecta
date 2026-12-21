import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { render } from '../utils/test-utils';
import ForgotPasswordPage from '../../pages/ForgotPasswordPage';

function renderForgot(passwordEnabled: boolean) {
  return render(
    <Routes>
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/login" element={<div>Login page</div>} />
    </Routes>,
    { wrapperOptions: { authenticated: false, route: '/forgot-password', passwordEnabled } },
  );
}

describe('ForgotPasswordPage (mock 04)', () => {
  it('says to ask an administrator, with no form', () => {
    renderForgot(true);
    expect(screen.getByRole('heading', { name: 'Forgot your password?' })).toBeInTheDocument();
    expect(screen.getByText('Passwords are reset by an administrator.')).toBeInTheDocument();
    expect(screen.getByText(/ask a knecta administrator to/i)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to sign in/i })).toHaveAttribute('href', '/login');
  });

  it('goes to sign-in when password sign-in is off', () => {
    renderForgot(false);
    expect(screen.getByText('Login page')).toBeInTheDocument();
  });
});
