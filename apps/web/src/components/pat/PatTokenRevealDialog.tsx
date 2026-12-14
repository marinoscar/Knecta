// The raw access token, shown once after Create. It lives only in the parent's
// state while this dialog is open: Done clears it.
import CheckIcon from '@mui/icons-material/Check';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  Tooltip,
} from '@mui/material';
import { useEffect, useState } from 'react';

import { useBreakpoint } from '../../ui';

export interface PatTokenRevealDialogProps {
  /** The raw token; null = closed. */
  token: string | null;
  onClose: () => void;
}

export function PatTokenRevealDialog({ token, onClose }: PatTokenRevealDialogProps) {
  const { isPhone } = useBreakpoint();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const done = () => {
    setCopied(false);
    onClose();
  };

  return (
    <Dialog open={token !== null} onClose={done} maxWidth="sm" fullWidth fullScreen={isPhone} aria-labelledby="pat-reveal-title">
      <DialogTitle id="pat-reveal-title">Your new access token</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Alert severity="warning">Copy your token now. You won't be able to see it again.</Alert>
          <TextField
            label="Token"
            value={token ?? ''}
            fullWidth
            multiline
            onFocus={(e) => e.target.select()}
            InputProps={{
              readOnly: true,
              sx: { fontFamily: 'monospace', fontSize: '0.875rem', wordBreak: 'break-all' },
              endAdornment: (
                <InputAdornment position="end">
                  <Tooltip title={copied ? 'Copied' : 'Copy'}>
                    <IconButton aria-label="Copy token" onClick={copy} edge="end" sx={{ width: 44, height: 44 }}>
                      {copied ? <CheckIcon fontSize="small" color="success" /> : <ContentCopyIcon fontSize="small" />}
                    </IconButton>
                  </Tooltip>
                </InputAdornment>
              ),
            }}
          />
          {copied && (
            <Alert severity="success" role="status">
              Copied
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button variant="contained" onClick={done}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}
