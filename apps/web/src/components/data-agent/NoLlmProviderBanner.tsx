import { Alert, Button } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { usePermissions } from '../../hooks/usePermissions';

export const LLM_PROVIDERS_ADMIN_PATH = '/admin/settings/llm-providers';

export interface NoLlmProviderBannerProps {
  /** Providers are still loading: render nothing. */
  isLoading: boolean;
  /** The provider fetch failed: render nothing (the error is handled elsewhere). */
  error: string | null;
  /** Number of enabled providers returned. */
  providerCount: number;
}

/**
 * Warns that no AI provider is configured, so the Data Agent cannot answer.
 * Shown only once providers have loaded without error and the list is empty.
 * Users who can manage providers get a link to the admin page.
 */
export function NoLlmProviderBanner({ isLoading, error, providerCount }: NoLlmProviderBannerProps) {
  const { hasPermission } = usePermissions();

  if (isLoading || error || providerCount > 0) return null;

  const canManage = hasPermission('llm_providers:write');

  return (
    <Alert
      severity="warning"
      sx={{ mb: 2, overflowWrap: 'anywhere' }}
      action={
        canManage ? (
          <Button color="inherit" size="small" component={RouterLink} to={LLM_PROVIDERS_ADMIN_PATH}>
            Add a provider
          </Button>
        ) : undefined
      }
    >
      No AI provider is configured. The Data Agent needs one to answer questions.
      {!canManage && ' Ask an administrator to add one.'}
    </Alert>
  );
}
