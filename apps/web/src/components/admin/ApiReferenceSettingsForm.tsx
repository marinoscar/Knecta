// The API reference (#808): `apiDocs.enabled` in the system settings, links to
// the page and its OpenAPI document, and how to call the API with a personal
// access token. The links follow the saved setting, not an unsaved change.
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { Box, Button, Divider, FormControlLabel, Stack, Switch, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { API_REFERENCE_PATH, OPENAPI_DOCUMENT_PATH } from '../../services/apiDocs';
import type { ApiDocsSystemSettings } from '../../types';
import { CodeBlock } from '../benchmarks/suite/CodeBlock';

export interface ApiReferenceSettingsFormProps {
  settings: ApiDocsSystemSettings | undefined;
  onSave: (apiDocs: ApiDocsSystemSettings) => Promise<void>;
  disabled?: boolean;
}

/** Opens in a new tab; a plain disabled button (no address) while the reference is off. */
function DocumentLink({ href, label, enabled }: { href: string; label: string; enabled: boolean }) {
  return (
    <Button
      variant="outlined"
      endIcon={<OpenInNewIcon />}
      disabled={!enabled}
      {...(enabled ? { href, target: '_blank', rel: 'noopener noreferrer' } : {})}
      sx={{ minHeight: 44 }}
    >
      {label}
    </Button>
  );
}

export function ApiReferenceSettingsForm({ settings, onSave, disabled }: ApiReferenceSettingsFormProps) {
  const saved = settings?.enabled ?? true;
  const [enabled, setEnabled] = useState(saved);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setEnabled(saved);
  }, [saved]);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave({ enabled });
    } finally {
      setIsSaving(false);
    }
  };

  const example = `curl -H "Authorization: Bearer pat_YOUR_TOKEN" \\\n${window.location.origin}/api/auth/me`;

  return (
    <Box>
      <Typography variant="h6" component="h2" gutterBottom>
        Documentation of the API
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        While it is on, anyone who can reach this address can read the reference without signing in. Switching it off hides
        the documentation only: the API keeps working.
      </Typography>
      <FormControlLabel
        control={
          <Switch
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            disabled={disabled}
            inputProps={{ role: 'switch' }}
          />
        }
        label="Show the API reference"
        sx={{ minHeight: 44 }}
      />
      <Box sx={{ mt: 2 }}>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={disabled || enabled === saved || isSaving}
          sx={{ minHeight: 44 }}
        >
          {isSaving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mt: 3 }}>
        <DocumentLink href={API_REFERENCE_PATH} label="Open the API reference" enabled={saved} />
        <DocumentLink href={OPENAPI_DOCUMENT_PATH} label="Open the OpenAPI document" enabled={saved} />
      </Stack>
      {!saved && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          The reference is off, so there is nothing to open.
        </Typography>
      )}

      <Divider sx={{ my: 3 }} />

      <Typography variant="h6" component="h2" gutterBottom>
        Use a personal access token
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        A script calls the API with a personal access token in the Authorization header. A token has the permissions of the
        person who created it.
      </Typography>
      <CodeBlock code={example} label="example request" />
      <Button component={RouterLink} to="/settings/tokens" sx={{ minHeight: 44, mt: 1, ml: -1 }}>
        Manage your access tokens
      </Button>
    </Box>
  );
}
