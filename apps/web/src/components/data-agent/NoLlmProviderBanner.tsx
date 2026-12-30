import { Alert, Button } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { usePermissions } from '../../hooks/usePermissions';

export const LLM_PROVIDERS_ADMIN_PATH = '/admin/settings/llm-providers';

export interface NoLlmProviderBannerProps {
  /** From `useLlmModels`: an empty list of models alone is not enough. */
  noProvider: boolean;
}

/**
 * Warns that no AI provider is configured, so the Data Agent cannot answer.
 * Users who can manage providers get a link to the admin page.
 */
export function NoLlmProviderBanner({ noProvider }: NoLlmProviderBannerProps) {
  const { hasPermission } = usePermissions();

  if (!noProvider) return null;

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
