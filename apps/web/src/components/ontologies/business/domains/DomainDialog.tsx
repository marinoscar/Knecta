/**
 * "Add domain" and "Describe <domain>" (#1292). The dialog keeps what was
 * typed when a save fails, and says why. "Add and add another" empties the
 * form for the next domain.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, TextField } from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';
import { MAX_BUSINESS_DOMAIN_DESCRIPTION, MAX_BUSINESS_DOMAIN_NAME, domainNameProblem } from '../../../../services/businessOntology';
import { useBreakpoint } from '../../../../ui';

export interface DomainFormValues {
  name: string;
  /** Null for none. */
  description: string | null;
}

export interface DomainDialogProps {
  open: boolean;
  /** The domain whose description is edited; null to add a domain. */
  describe: string | null;
  domains: ReadonlyArray<{ name: string; description: string | null }>;
  busy: boolean;
  onClose: () => void;
  /** Resolves with why the save failed, or null. With `another` the dialog stays open. */
  onSave: (values: DomainFormValues, another: boolean) => Promise<string | null>;
}

export function DomainDialog({ open, describe, domains, busy, onClose, onSave }: DomainDialogProps) {
  const { isPhone } = useBreakpoint();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const adding = describe === null;
  // Kept while the dialog fades out, so its title and fields do not change. Right from the first
  // render of an open dialog: the field to focus depends on it.
  const [kept, setKept] = useState<string | null>(describe);
  if (open && kept !== describe) setKept(describe);
  const shown = open ? describe : kept;

  useEffect(() => {
    if (!open) return;
    setName('');
    setDescription(domains.find((d) => d.name === describe)?.description ?? '');
    setError(null);
    setTried(false);
    // Only when the dialog opens: a read of the domains must not replace what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, describe]);

  const existing = domains.find((d) => d.name.toLowerCase() === name.trim().toLowerCase());
  // While saving, the name just added is in the list already.
  const exists = existing && !busy ? `There is already a domain called ${existing.name}.` : null;
  const invalid = tried && !busy ? domainNameProblem(name) : null;
  const nameError = shown === null ? (exists ?? invalid) : null;

  const save = async (another: boolean) => {
    if (busy) return;
    setTried(true);
    if (adding && (existing || domainNameProblem(name))) {
      nameField.current?.focus();
      return;
    }
    setError(null);
    const failure = await onSave({ name: name.trim(), description: description.trim() || null }, another);
    if (failure) {
      setError(failure);
      return;
    }
    if (another) {
      setName('');
      setDescription('');
      setTried(false);
      nameField.current?.focus();
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(false);
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="domain-dialog-title">
      <form onSubmit={submit} noValidate>
        <DialogTitle id="domain-dialog-title" sx={{ pr: 7, overflowWrap: 'anywhere' }}>
          {shown === null ? 'Add domain' : `Describe ${shown}`}
          <IconButton aria-label="Close" onClick={onClose} disabled={busy} sx={{ position: 'absolute', right: 8, top: 8, width: 44, height: 44 }}>
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {shown === null && (
            <>
              <DialogContentText>A domain is an area of your business that groups concepts.</DialogContentText>
              <TextField
                label="Name"
                required
                autoFocus
                fullWidth
                inputRef={nameField}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                error={!!nameError}
                helperText={nameError}
                inputProps={{ maxLength: MAX_BUSINESS_DOMAIN_NAME }}
              />
            </>
          )}
          <TextField
            label="What belongs here?"
            autoFocus={shown !== null}
            fullWidth
            multiline
            minRows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            helperText="Optional. Your team sees it when they choose a domain."
            inputProps={{ maxLength: MAX_BUSINESS_DOMAIN_DESCRIPTION }}
            sx={{ mt: shown === null ? 0 : 1 }}
          />
          {error && <Alert severity="error">{error}</Alert>}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 }, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {shown === null && (
            <Button variant="outlined" onClick={() => void save(true)} disabled={busy}>
              Add and add another
            </Button>
          )}
          <Button type="submit" variant="contained" disabled={busy}>
            {busy ? 'Saving…' : shown === null ? 'Add domain' : 'Save'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
