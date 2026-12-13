import { useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Box, Typography, Stack, Divider } from '@mui/material';
import { useAuth } from '../contexts/AuthContext';
import { OAuthButton } from '../components/auth/OAuthButton';
import { AuthCard } from '../components/auth/AuthCard';
import { LoadingSpinner } from '../components/common/LoadingSpinner';
import { safeReturnPath } from '../utils/returnUrl';

interface LocationState {
  from?: { pathname: string; search: string };
}

export default function LoginPage() {
  const { isAuthenticated, isLoading, providers, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  // Get the return URL from location state (set by ProtectedRoute)
  const state = location.state as LocationState | null;
  // Only a same-origin path is followed.
  const returnUrl =
    (state?.from ? safeReturnPath(`${state.from.pathname}${state.from.search || ''}`) : null) ?? '/';

  // Redirect if already authenticated
  useEffect(() => {
    if (isAuthenticated && !isLoading) {
      navigate(returnUrl, { replace: true });
    }
  }, [isAuthenticated, isLoading, navigate, returnUrl]);

  if (isLoading) {
    return <LoadingSpinner fullScreen />;
  }

  return (
    <AuthCard title="Welcome" subtitle="Sign in to continue">
      <Divider sx={{ mb: 3 }}>
        <Typography variant="body2" color="text.secondary">
          Sign in with
        </Typography>
      </Divider>

      {/* OAuth Providers */}
      <Stack spacing={2}>
        {providers.length > 0 ? (
          providers.map((provider) => (
            <OAuthButton
              key={provider.name}
              provider={provider.name}
              onClick={() => login(provider.name)}
            />
          ))
        ) : (
          <Typography color="text.secondary" textAlign="center">
            No authentication providers configured
          </Typography>
        )}
      </Stack>

      {/* Footer */}
      <Box sx={{ mt: 4, textAlign: 'center' }}>
        <Typography variant="caption" color="text.secondary">
          By signing in, you agree to our Terms of Service and Privacy Policy
        </Typography>
      </Box>
    </AuthCard>
  );
}
