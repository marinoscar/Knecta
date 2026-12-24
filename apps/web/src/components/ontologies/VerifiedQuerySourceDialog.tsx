import { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import type { ModelSources } from '../../hooks/useModelSources';
import { ConnectionChoice } from './ConnectionChoice';
import { sourceRefusalText, type SourceRefusal } from './verifiedQuerySource';

export interface VerifiedQuerySourceDialogProps {
  question: string;
  refusal: SourceRefusal;
  sources: ModelSources;
  busy: boolean;
  /** Tries the same action again on that connection. */
  onChoose: (sourceKey: string) => void;
  onClose: () => void;
}

/** Asks which connection a stored verified query reads, when its SQL does not tell (#648). */
export function VerifiedQuerySourceDialog({ question, refusal, sources, busy, onChoose, onClose }: VerifiedQuerySourceDialogProps) {
  const [sourceKey, setSourceKey] = useState('');
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="verified-query-source-title">
      <DialogTitle id="verified-query-source-title">Choose the connection</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{question}</Typography>
          <Alert severity="warning">{sourceRefusalText(refusal, sources.nameOf)}</Alert>
          <ConnectionChoice
            sourceKeys={refusal.sourceKeys}
            value={sourceKey}
            onChange={setSourceKey}
            emptyLabel="Choose a connection"
            disabled={busy}
            sources={sources}
          />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => onChoose(sourceKey)} disabled={busy || !sourceKey}>
          {busy ? 'Checking…' : 'Check on this connection'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
