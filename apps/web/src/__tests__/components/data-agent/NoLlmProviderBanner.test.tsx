import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { render, mockUser, mockAdminUser } from '../../utils/test-utils';
import { NoLlmProviderBanner } from '../../../components/data-agent/NoLlmProviderBanner';

const MESSAGE = /No AI provider is configured\. The Data Agent needs one to answer questions\./;

const providerAdmin = {
  ...mockAdminUser,
  permissions: [...mockAdminUser.permissions, 'llm_providers:read', 'llm_providers:write'],
};

// When there is no provider: `useLlmModels.test.ts`
describe('NoLlmProviderBanner', () => {
  it('renders nothing while there is a provider, or it is not known', () => {
    render(<NoLlmProviderBanner noProvider={false} />);
    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
  });

  it('gives a user with llm_providers:write a link to the LLM providers page', () => {
    render(<NoLlmProviderBanner noProvider />, { wrapperOptions: { user: providerAdmin } });
    expect(screen.getByText(MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add a provider' })).toHaveAttribute('href', '/admin/settings/llm-providers');
    expect(screen.queryByText(/Ask an administrator to add one\./)).not.toBeInTheDocument();
  });

  it.each([
    ['a user', mockUser],
    ['an administrator without llm_providers:write', mockAdminUser],
  ])('tells %s to ask an administrator', (_who, user) => {
    render(<NoLlmProviderBanner noProvider />, { wrapperOptions: { user } });
    expect(screen.getByText(/Ask an administrator to add one\./)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add a provider' })).not.toBeInTheDocument();
  });
});
