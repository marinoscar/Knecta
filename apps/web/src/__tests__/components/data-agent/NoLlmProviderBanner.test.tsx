import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { render, mockUser, mockAdminUser } from '../../utils/test-utils';
import { NoLlmProviderBanner } from '../../../components/data-agent/NoLlmProviderBanner';

const MESSAGE = /No AI provider is configured\. The Data Agent needs one to answer questions\./;

const providerAdmin = {
  ...mockAdminUser,
  permissions: [...mockAdminUser.permissions, 'llm_providers:read', 'llm_providers:write'],
};

describe('NoLlmProviderBanner', () => {
  it('renders nothing while providers are loading', () => {
    render(<NoLlmProviderBanner isLoading error={null} providerCount={0} />);
    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
  });

  it('renders nothing when the provider fetch failed', () => {
    render(<NoLlmProviderBanner isLoading={false} error="Network error" providerCount={0} />);
    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
  });

  it('renders nothing when at least one provider exists', () => {
    render(<NoLlmProviderBanner isLoading={false} error={null} providerCount={1} />);
    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
  });

  it('shows the warning when providers loaded and the list is empty', () => {
    render(<NoLlmProviderBanner isLoading={false} error={null} providerCount={0} />);
    expect(screen.getByText(MESSAGE)).toBeInTheDocument();
  });

  it('gives a user with llm_providers:write a link to the LLM providers page', () => {
    render(<NoLlmProviderBanner isLoading={false} error={null} providerCount={0} />, {
      wrapperOptions: { user: providerAdmin },
    });
    const link = screen.getByRole('link', { name: 'Add a provider' });
    expect(link).toHaveAttribute('href', '/admin/settings/llm-providers');
    expect(screen.queryByText(/Ask an administrator to add one\./)).not.toBeInTheDocument();
  });

  it('tells a user without llm_providers:write to ask an administrator', () => {
    render(<NoLlmProviderBanner isLoading={false} error={null} providerCount={0} />, {
      wrapperOptions: { user: mockUser },
    });
    expect(screen.getByText(/Ask an administrator to add one\./)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add a provider' })).not.toBeInTheDocument();
  });

  it('does not show the link to an admin role without llm_providers:write', () => {
    render(<NoLlmProviderBanner isLoading={false} error={null} providerCount={0} />, {
      wrapperOptions: { user: mockAdminUser },
    });
    expect(screen.queryByRole('link', { name: 'Add a provider' })).not.toBeInTheDocument();
    expect(screen.getByText(/Ask an administrator to add one\./)).toBeInTheDocument();
  });
});
