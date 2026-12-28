/**
 * "Assign domain…" for a selection of concepts (SMQ.21): an existing domain,
 * "Unassigned" or a new name, then one write for the whole selection.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import { useBreakpoint } from '../../../../ui';
import { ConceptDomainPicker } from './ConceptDomainPicker';

export interface AssignDomainDialogProps {
  open: boolean;
  title: string;
  body?: ReactNode;
  /** The domains of the ontology. */
  domains: ReadonlyArray<{ name: string; description: string | null; concepts: number }>;
  busy: boolean;
  /** A failed write, in plain words. */
  error?: string | null;
  onClose: () => void;
  /** Null for "Unassigned". */
  onAssign: (domain: string | null) => void;
}

export function AssignDomainDialog({ open, title, body, domains, busy, error, onClose, onAssign }: AssignDomainDialogProps) {
  const { isPhone } = useBreakpoint();
  const [choice, setChoice] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (open) setChoice(undefined);
  }, [open]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (choice !== undefined && !busy) onAssign(choice);
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" fullScreen={isPhone} aria-labelledby="assign-domain-title">
      <form onSubmit={submit} noValidate>
        <DialogTitle id="assign-domain-title" sx={{ overflowWrap: 'anywhere' }}>
          {title}
        </DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {body && <DialogContentText sx={{ overflowWrap: 'anywhere' }}>{body}</DialogContentText>}
          <ConceptDomainPicker
            domains={domains}
            value={choice}
            onChange={setChoice}
            label="Domain"
            fieldLabel="Domain"
            helperText='Pick a domain, pick "Unassigned", or type a new name.'
            disabled={busy}
            autoFocus
            fullWidth
          />
          {error && <Alert severity="error">{error}</Alert>}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={busy || choice === undefined}>
            {busy ? 'Assigning…' : 'Assign'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
