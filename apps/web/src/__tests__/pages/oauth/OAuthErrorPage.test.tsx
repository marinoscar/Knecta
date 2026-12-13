// `/oauth/error?code=` (issue #95, contract §7).
import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import OAuthErrorPage, { OAUTH_ERROR_COPY, OAUTH_UNKNOWN_ERROR } from '../../../pages/oauth/OAuthErrorPage';

describe('OAuthErrorPage', () => {
  it.each(Object.entries(OAUTH_ERROR_COPY))('explains %s in plain language', (code, copy) => {
    render(<OAuthErrorPage />, { wrapperOptions: { authenticated: false, route: `/oauth/error?code=${code}` } });
    expect(screen.getByRole('heading', { level: 1, name: copy.title })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(copy.body);
    expect(screen.queryByText(code)).toBeNull();
  });

  it.each(['', '?code=something_else', '?code=__proto__', '?code=toString'])('shows the generic message for %s', (query) => {
    render(<OAuthErrorPage />, { wrapperOptions: { authenticated: false, route: `/oauth/error${query}` } });
    expect(screen.getByRole('heading', { level: 1, name: OAUTH_UNKNOWN_ERROR.title })).toBeInTheDocument();
  });

  it('distinguishes the three codes', () => {
    const titles = new Set(Object.values(OAUTH_ERROR_COPY).map((c) => c.title));
    expect(titles.size).toBe(3);
  });

  it('links home', () => {
    render(<OAuthErrorPage />, { wrapperOptions: { authenticated: false, route: '/oauth/error?code=invalid_client' } });
    expect(screen.getByRole('link', { name: 'Go to Knecta' })).toHaveAttribute('href', '/');
  });
});
