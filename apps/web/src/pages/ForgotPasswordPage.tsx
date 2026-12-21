import { Link as RouterLink, Navigate } from 'react-router-dom';
import { Alert, Box, Link } from '@mui/material';
import { ArrowBack, Lock } from '@mui/icons-material';
import { alpha } from '@mui/material/styles';
import { useAuth } from '../contexts/AuthContext';
import { AuthCard } from '../components/auth/AuthCard';
import { LoadingSpinner } from '../components/common/LoadingSpinner';

/**
 * Forgot password (epic #381, mock 04): Knecta sends no email, so the page
 * only says to ask an administrator. No form, no request.
 */
export default function ForgotPasswordPage() {
  const { providersLoaded, passwordEnabled } = useAuth();

  if (!providersLoaded) return <LoadingSpinner fullScreen />;
  // Without password sign-in there is no password to forget.
  if (!passwordEnabled) return <Navigate to="/login" replace />;

  return (
    <AuthCard
      title="Forgot your password?"
      subtitle="Passwords are reset by an administrator."
      icon={
        <Box
          sx={{
            width: 56,
            height: 56,
            borderRadius: '50%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'primary.main',
            bgcolor: (theme) => alpha(theme.palette.primary.main, 0.16),
          }}
        >
          <Lock />
        </Box>
      }
    >
      <Alert severity="info" role="note" sx={{ mb: 3 }}>
        Ask a Knecta administrator to <strong>set a new password</strong> for you. You will choose
        your own the next time you sign in.
      </Alert>
      <Box sx={{ textAlign: 'center' }}>
        <Link
          component={RouterLink}
          to="/login"
          variant="body2"
          sx={{ minHeight: 44, display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
        >
          <ArrowBack fontSize="small" aria-hidden />
          Back to sign in
        </Link>
      </Box>
    </AuthCard>
  );
}
