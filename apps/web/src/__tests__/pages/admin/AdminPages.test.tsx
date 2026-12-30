// The administration pages for people and AI providers (Users, Allowlist, LLM
// providers), which replaced UserManagementPage's tabs and SystemSettingsPage's
// LLM tab. The permission redirect the old pages did themselves is the settings
// route guard's job (RequireSettingsCard.test.tsx, AppSettingsRoutes.test.tsx).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { render, mockAdminUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import UsersPage from '../../../pages/admin/UsersPage';
import AllowlistPage from '../../../pages/admin/AllowlistPage';
import LlmProvidersPage from '../../../pages/admin/LlmProvidersPage';

vi.mock('../../../components/admin/UserList', () => ({
  UserList: vi.fn(() => <div data-testid="user-list">UserList Component</div>),
}));
vi.mock('../../../components/admin/AllowlistTable', () => ({
  AllowlistTable: vi.fn(() => <div data-testid="allowlist-table">AllowlistTable Component</div>),
}));
vi.mock('../../../components/admin/LlmProviderSettings', () => ({
  LlmProviderSettings: vi.fn(() => <div data-testid="llm-providers">LlmProviderSettings Component</div>),
}));

import { UserList } from '../../../components/admin/UserList';
import { AllowlistTable } from '../../../components/admin/AllowlistTable';
import { LlmProviderSettings } from '../../../components/admin/LlmProviderSettings';

const PAGES = [
  { name: 'Users', Page: UsersPage, testId: 'user-list', Component: UserList, description: 'Add people, see how each one signs in, and help someone who is locked out.' },
  { name: 'Allowlist', Page: AllowlistPage, testId: 'allowlist-table', Component: AllowlistTable, description: 'The email addresses allowed to sign in.' },
  { name: 'LLM providers', Page: LlmProvidersPage, testId: 'llm-providers', Component: LlmProviderSettings, description: 'The AI providers, their models and who can use each model.' },
] as const;

let restore: (() => void) | null = null;

describe.each(PAGES)('$name page', ({ name, Page, testId, Component, description }) => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('shows the card title as the one page heading, and its description', () => {
    render(<Page />, { wrapperOptions: { user: mockAdminUser } });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name })).toBeInTheDocument();
    expect(screen.getByText(description)).toBeInTheDocument();
  });

  it('renders its component inside an outlined panel; the LLM providers have cards of their own', () => {
    const { container } = render(<Page />, { wrapperOptions: { user: mockAdminUser } });
    const content = screen.getByTestId(testId);
    const props = (vi.mocked(Component).mock.calls[0] as unknown[])[0];
    if (name === 'LLM providers') {
      expect(content.closest('.MuiPaper-outlined')).toBeNull();
      expect(props).toMatchObject({ adding: false });
      fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));
      expect(vi.mocked(Component)).toHaveBeenLastCalledWith(expect.objectContaining({ adding: true }), expect.anything());
    } else {
      expect(content.closest('.MuiPaper-outlined')).not.toBeNull();
      expect(props).toEqual({});
    }
    expect(container.querySelector('.MuiContainer-maxWidthLg')).not.toBeNull();
  });

  it('links back to Administration from sm up', () => {
    render(<Page />, { wrapperOptions: { user: mockAdminUser } });
    expect(screen.getByRole('link', { name: '← Administration' })).toHaveAttribute('href', '/admin/settings');
  });

  it('omits the back link on a phone', () => {
    restore = mockViewportWidth(390);
    render(<Page />, { wrapperOptions: { user: mockAdminUser } });
    expect(screen.queryByRole('link', { name: /Administration/ })).toBeNull();
    expect(screen.getByTestId(testId)).toBeInTheDocument();
  });

  it('has no tabs any more', () => {
    render(<Page />, { wrapperOptions: { user: mockAdminUser } });
    expect(screen.queryByRole('tab')).toBeNull();
  });
});
