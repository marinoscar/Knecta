/** "Cancel run" under the phases of a live run, full width as in mock 03. */
import { Alert, Button } from '@mui/material';
import { StopCircleOutlined as CancelIcon } from '@mui/icons-material';

export function CancelRunButton({ show, cancelling, error, onCancel }: { show: boolean; cancelling: boolean; error: string | null; onCancel: () => void }) {
  return (
    <>
      {error && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {error}
        </Alert>
      )}
      {show && (
        <Button variant="outlined" color="error" fullWidth startIcon={<CancelIcon />} onClick={onCancel} disabled={cancelling} sx={{ minHeight: 44, mt: 2 }}>
          {cancelling ? 'Cancelling…' : 'Cancel run'}
        </Button>
      )}
    </>
  );
}
