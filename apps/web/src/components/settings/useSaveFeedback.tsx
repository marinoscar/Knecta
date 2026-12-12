// The save feedback of a settings page: a success snackbar and an error
// snackbar, one of each per page. `feedback` is rendered once by the page.
import { Alert, Snackbar } from '@mui/material';
import { useCallback, useState, type ReactNode } from 'react';

export interface SaveFeedback {
  /** Show a short success message ("Profile updated"). */
  succeed: (message: string) => void;
  /** Show the error's message, or `fallback` when it has none. */
  fail: (error: unknown, fallback: string) => void;
  /** The two snackbars. */
  feedback: ReactNode;
}

export function useSaveFeedback(): SaveFeedback {
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const succeed = useCallback((message: string) => setSuccessMessage(message), []);
  const fail = useCallback((error: unknown, fallback: string) => {
    setErrorMessage(error instanceof Error && error.message ? error.message : fallback);
  }, []);

  const feedback = (
    <>
      <Snackbar open={!!successMessage} autoHideDuration={3000} onClose={() => setSuccessMessage(null)} message={successMessage} />
      <Snackbar open={!!errorMessage} autoHideDuration={5000} onClose={() => setErrorMessage(null)}>
        <Alert severity="error" onClose={() => setErrorMessage(null)}>
          {errorMessage}
        </Alert>
      </Snackbar>
    </>
  );

  return { succeed, fail, feedback };
}
