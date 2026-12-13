// The client secret, shown once (after New client or Rotate secret). It lives
// only in this dialog's props: closing it forgets the secret.
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack } from '@mui/material';

import { useBreakpoint } from '../../ui';
import { CopyField } from './CopyField';

export interface ClientSecretDialogProps {
  /** null = closed. */
  secret: { clientName: string; clientId: string; clientSecret: string } | null;
  onClose: () => void;
}

export function ClientSecretDialog({ secret, onClose }: ClientSecretDialogProps) {
  const { isPhone } = useBreakpoint();
  return (
    <Dialog open={secret !== null} onClose={onClose} maxWidth="sm" fullWidth fullScreen={isPhone} aria-labelledby="client-secret-title">
      <DialogTitle id="client-secret-title" sx={{ overflowWrap: 'anywhere' }}>
        Client secret for {secret?.clientName}
      </DialogTitle>
      <DialogContent>
        {secret && (
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Alert severity="warning">Copy the secret now. It is shown only once; if you lose it, rotate it.</Alert>
            <CopyField label="Client ID" value={secret.clientId} />
            <CopyField label="Client secret" value={secret.clientSecret} />
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button variant="contained" onClick={onClose}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}
