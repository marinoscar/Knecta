import { Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import type { ConnectionTestResult, DataConnection, TestConnectionPayload, UpdateConnectionPayload } from '../../types';
import { useBreakpoint } from '../../ui';
import { ConnectionForm } from './ConnectionForm';
import { QueryHistorySection } from './QueryHistorySection';
import { useQueryHistoryForm } from './useQueryHistoryForm';

interface ConnectionDialogProps {
  open: boolean;
  onClose: () => void;
  onSave: (data: UpdateConnectionPayload) => Promise<void>;
  onTestNew: (data: TestConnectionPayload) => Promise<ConnectionTestResult>;
  /** The connection to edit; null only while the dialog is closed. */
  connection: DataConnection | null;
  /** Of the connection itself the person may change the name and description only. The query history stays: its owner sets it. */
  settingsReadOnly?: boolean;
}

/** `ConnectionForm` and the query history settings (#1349) in a dialog, to edit a connection. A new one has its own page (`NewConnectionPage`). */
export function ConnectionDialog({ open, onClose, onSave, onTestNew, connection, settingsReadOnly }: ConnectionDialogProps) {
  const { isPhone } = useBreakpoint();
  const history = useQueryHistoryForm(open && connection ? connection.id : null);

  return (
    <ConnectionForm
      connection={connection}
      settingsReadOnly={settingsReadOnly}
      resetKey={open}
      onTestNew={onTestNew}
      onSave={async (data) => {
        if (history.invalid) throw new Error('Correct the query history settings, then save again.');
        await onSave(data);
        await history.save();
        onClose();
      }}
    >
      {({ fields, error, isSubmitting, isTesting, canTest, testDisabled, test, submit }) => (
        <Dialog open={open} onClose={() => !isSubmitting && onClose()} maxWidth="sm" fullWidth fullScreen={isPhone}>
          <DialogTitle>Edit Connection</DialogTitle>
          <DialogContent>
            <Box display="flex" flexDirection="column" gap={2} mt={1}>
              {error}
              {fields}
              {connection && <QueryHistorySection form={history} connectionName={connection.name} disabled={isSubmitting} />}
            </Box>
          </DialogContent>
          <DialogActions>
            {canTest && (
              <Button onClick={test} disabled={testDisabled}>
                {isTesting ? <CircularProgress size={20} /> : 'Test Connection'}
              </Button>
            )}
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
