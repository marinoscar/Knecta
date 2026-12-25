import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { peekReturnPath, storeReturnPath } from '../../utils/returnUrl';
import { ErrorBanner } from '../../ui';
import { AuthCard } from '../auth/AuthCard';
import { LoadingSpinner } from './LoadingSpinner';

/** The page a user with a temporary password must use before anything else (epic #381). */
export const CHANGE_PASSWORD_PATH = '/change-password';

export function ProtectedRoute() {
  const { user, isLoading, passwordChangeRequired, sessionError, retrySession } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <LoadingSpinner fullScreen />;
  }

  // Knecta did not answer: the person may still be signed in, so do not send them to the sign-in page
  if (!user && sessionError) {
    return (
      <AuthCard title="Your session could not be checked">
        <ErrorBanner error={sessionError} onRetry={() => void retrySession?.()} />
      </AuthCard>
    );
  }

  if (!user) {
    // The full path and query survive the sign-in round trip (the provider
    // redirect drops router state), so the person lands back where they were:
    // an OAuth consent page keeps its `?request=` id. Only a same-origin path is stored.
    storeReturnPath(`${location.pathname}${location.search}${location.hash}`);
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  // A temporary password: every protected page leads to the forced change
  // until it is done (the API refuses everything else with 403
  // PASSWORD_CHANGE_REQUIRED). The first page asked for is kept to continue to.
  if (passwordChangeRequired && location.pathname !== CHANGE_PASSWORD_PATH) {
    if (!peekReturnPath()) storeReturnPath(`${location.pathname}${location.search}${location.hash}`);
    return <Navigate to={CHANGE_PASSWORD_PATH} replace />;
  }

  return <Outlet />;
}
