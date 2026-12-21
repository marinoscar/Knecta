import { Alert, Button } from '@mui/material';

export interface ErrorBannerProps {
  /** The message; `null` renders nothing. */
  error: string | null;
  onRetry?: () => void;
  /** The retry button's text (default "Retry"). */
  retryLabel?: string;
  onClose?: () => void;
}

/** A failed load or change, announced to assistive technology (`role="alert"`). */
export function ErrorBanner({ error, onRetry, retryLabel = 'Retry', onClose }: ErrorBannerProps) {
  if (!error) return null;
  return (
    <Alert
      severity="error"
      role="alert"
      sx={{ mb: 2, overflowWrap: 'anywhere' }}
      onClose={onClose}
      action={
        onRetry ? (
          <Button color="inherit" size="small" onClick={onRetry}>
            {retryLabel}
          </Button>
        ) : undefined
      }
    >
      {error}
    </Alert>
  );
}
