import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { storeReturnPath } from '../../utils/returnUrl';
import { LoadingSpinner } from './LoadingSpinner';

export function ProtectedRoute() {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <LoadingSpinner fullScreen />;
  }

  if (!user) {
    // The full path and query survive the sign-in round trip (the provider
    // redirect drops router state), so the person lands back where they were:
    // an OAuth consent page keeps its `?request=` id. Only a same-origin path is stored.
    storeReturnPath(`${location.pathname}${location.search}${location.hash}`);
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <Outlet />;
}
