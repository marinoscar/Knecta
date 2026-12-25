import { Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import type { ConnectionTestResult, DataConnection, TestConnectionPayload, UpdateConnectionPayload } from '../../types';
import { useBreakpoint } from '../../ui';
import { ConnectionForm } from './ConnectionForm';

interface ConnectionDialogProps {
  open: boolean;
  onClose: () => void;
  onSave: (data: UpdateConnectionPayload) => Promise<void>;
  onTestNew: (data: TestConnectionPayload) => Promise<ConnectionTestResult>;
  /** The connection to edit; null only while the dialog is closed. */
  connection: DataConnection | null;
}

/** `ConnectionForm` in a dialog, to edit a connection. A new one has its own page (`NewConnectionPage`). */
export function ConnectionDialog({ open, onClose, onSave, onTestNew, connection }: ConnectionDialogProps) {
  const { isPhone } = useBreakpoint();

  return (
    <ConnectionForm
      connection={connection}
      resetKey={open}
      onTestNew={onTestNew}
      onSave={async (data) => {
        await onSave(data);
        onClose();
      }}
    >
      {({ fields, error, isSubmitting, isTesting, testDisabled, test, submit }) => (
        <Dialog open={open} onClose={() => !isSubmitting && onClose()} maxWidth="sm" fullWidth fullScreen={isPhone}>
          <DialogTitle>Edit Connection</DialogTitle>
          <DialogContent>
            <Box display="flex" flexDirection="column" gap={2} mt={1}>
              {error}
              {fields}
            </Box>
          </DialogContent>
          <DialogActions>
            <Button onClick={test} disabled={testDisabled}>
              {isTesting ? <CircularProgress size={20} /> : 'Test Connection'}
            </Button>
            <Box sx={{ flex: 1 }} />
            <Button onClick={onClose} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button variant="contained" onClick={submit} disabled={isSubmitting}>
              {isSubmitting ? <CircularProgress size={20} /> : 'Save Changes'}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </ConnectionForm>
  );
}
