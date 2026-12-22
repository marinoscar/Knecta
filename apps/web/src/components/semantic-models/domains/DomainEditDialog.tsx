/**
 * The name and description of a domain (SMQ.21): "New domain" and Edit. The
 * limits are the API's (60 and 300 characters, a unique name); the API checks
 * them again.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import { MAX_DOMAIN_DESCRIPTION, MAX_DOMAIN_NAME, type DomainsView, type ModelDomain } from '../../../services/semanticModelDomains';
import { useBreakpoint } from '../../../ui';
import { domainFormProblem } from './domainChanges';

export interface DomainEditDialogProps {
  open: boolean;
  /** The domain to edit; null for a new one. */
  domain: ModelDomain | null;
  view: DomainsView;
  busy: boolean;
  onClose: () => void;
  onSave: (form: { name: string; description: string }) => void;
}

export function DomainEditDialog({ open, domain, view, busy, onClose, onSave }: DomainEditDialogProps) {
  const { isPhone } = useBreakpoint();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(domain?.name ?? '');
    setDescription(domain?.description ?? '');
    setTouched(false);
  }, [open, domain]);

  const problem = domainFormProblem(view, { name, description }, domain?.name ?? null);
  const unchanged = domain !== null && name.trim() === domain.name && description.trim() === domain.description;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (problem || unchanged) return;
    onSave({ name: name.trim(), description: description.trim() });
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="domain-edit-title">
      <form onSubmit={submit} noValidate>
        <DialogTitle id="domain-edit-title" sx={{ overflowWrap: 'anywhere' }}>
          {domain ? `Edit ${domain.name}` : 'New domain'}
        </DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
          <TextField
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            required
            fullWidth
            error={touched && Boolean(problem?.name)}
            helperText={(touched && problem?.name) || `${name.trim().length} of ${MAX_DOMAIN_NAME} characters`}
            inputProps={{ maxLength: MAX_DOMAIN_NAME + 20 }}
          />
          <TextField
            label="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            fullWidth
            multiline
            minRows={3}
            error={Boolean(problem?.description)}
            helperText={problem?.description || `What this part of the business covers. ${description.trim().length} of ${MAX_DOMAIN_DESCRIPTION} characters`}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={busy || unchanged}>
            {domain ? 'Save' : 'Add domain'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
