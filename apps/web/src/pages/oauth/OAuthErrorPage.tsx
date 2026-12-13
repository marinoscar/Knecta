// `/oauth/error?code=`: public. The authorize endpoint sends the browser here,
// instead of back to the app, when it cannot trust where the app wants to
// return (contract §5): MCP is off, the client is unknown or disabled, or the
// redirect URI is not one the client registered.
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { Button, Typography } from '@mui/material';

import { AuthCard } from '../../components/auth/AuthCard';
import type { OAuthErrorCode } from '../../types/oauth';

interface ErrorCopy {
  title: string;
  body: string;
}

export const OAUTH_ERROR_COPY: Record<OAuthErrorCode, ErrorCopy> = {
  mcp_disabled: {
    title: 'AI app connections are off',
    body: 'An administrator has turned off connections from AI apps for this Knecta workspace. Ask your administrator to turn them on, then connect again.',
  },
  invalid_client: {
    title: "This app isn't recognised",
    body: "Knecta doesn't know the app that sent you here, or an administrator has disabled it. Connect again from your AI app, or ask your administrator.",
  },
  invalid_redirect_uri: {
    title: "This connection can't continue",
    body: "The app asked to return to an address it didn't register with Knecta, so the connection was stopped to protect your account.",
  },
};

export const OAUTH_UNKNOWN_ERROR: ErrorCopy = {
  title: 'Something went wrong',
  body: "The connection couldn't be started. Close this window and connect again from your AI app.",
};

export function oauthErrorCopy(code: string | null): ErrorCopy {
  return code && Object.prototype.hasOwnProperty.call(OAUTH_ERROR_COPY, code)
    ? OAUTH_ERROR_COPY[code as OAuthErrorCode]
    : OAUTH_UNKNOWN_ERROR;
}

export default function OAuthErrorPage() {
  const [searchParams] = useSearchParams();
  const copy = oauthErrorCopy(searchParams.get('code'));

  return (
    <AuthCard title={copy.title}>
      <Typography role="alert" sx={{ mb: 3, overflowWrap: 'anywhere' }}>
        {copy.body}
      </Typography>
      <Button component={RouterLink} to="/" variant="outlined" fullWidth size="large" sx={{ minHeight: 44 }}>
        Go to Knecta
      </Button>
    </AuthCard>
  );
}
