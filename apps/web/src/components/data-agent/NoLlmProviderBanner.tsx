import { Alert, Button } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { usePermissions } from '../../hooks/usePermissions';

export const LLM_PROVIDERS_ADMIN_PATH = '/admin/settings/llm-providers';

export interface NoLlmProviderBannerProps {
  /** The models are still loading: render nothing. */
  isLoading: boolean;
  /** The models could not be read: render nothing. */
  error: string | null;
  /** How many models the person may use. */
  modelCount: number;
}

/**
 * Warns that no AI provider is configured, so the Data Agent cannot answer.
 * Shown only once the models have loaded without error and the list is empty.
 * Users who can manage providers get a link to the admin page.
 */
export function NoLlmProviderBanner({ isLoading, error, modelCount }: NoLlmProviderBannerProps) {
  const { hasPermission } = usePermissions();

  if (isLoading || error || modelCount > 0) return null;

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
