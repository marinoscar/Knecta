import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Box, Typography, CircularProgress, Alert, Button } from '@mui/material';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { AuthCard } from '../components/auth/AuthCard';
import { takeReturnPath } from '../utils/returnUrl';

export default function AuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { refreshUser } = useAuth();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleCallback = async () => {
      const token = searchParams.get('token');
      const errorParam = searchParams.get('error');

      if (errorParam) {
        setError(errorParam);
        return;
      }

      if (!token) {
        setError('No authentication token received');
        return;
      }

      try {
        // Store the access token
        api.setAccessToken(token);

        // Fetch user data
        await refreshUser();

        // Get the return path and clear it: only a same-origin path (one
        // leading `/`, never `//` or `/\`) is followed, anything else goes home.
        const returnUrl = takeReturnPath();

        // Navigate to return URL
        navigate(returnUrl, { replace: true });
      } catch (err) {
        setError('Failed to complete authentication');
        api.setAccessToken(null);
      }
    };

    handleCallback();
  }, [searchParams, navigate, refreshUser]);

  if (error) {
    const isNotAuthorized = error.toLowerCase().includes('not authorized');

    return (
      <AuthCard title="Sign-in failed">
        <Alert severity="error" sx={{ mb: 3, overflowWrap: 'anywhere' }}>
          <Typography variant="body1" gutterBottom>
            {error}
          </Typography>
          {isNotAuthorized && (
            <Typography variant="body2" sx={{ mt: 1 }}>
              If you believe this is an error, please contact your system
              administrator.
            </Typography>
          )}
        </Alert>
        <Button component="a" href="/login" variant="contained" fullWidth size="large" sx={{ minHeight: 44 }}>
          Return to login
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <Box
        role="status"
        sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, py: 2 }}
      >
        <CircularProgress />
        <Typography>Completing authentication...</Typography>
      </Box>
    </AuthCard>
  );
}
