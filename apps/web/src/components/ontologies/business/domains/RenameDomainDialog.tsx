/**
 * "Rename…" for a domain of the ontology (SMQ.21). A name another domain
 * already has merges the two, and the dialog says so before the write.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import { MAX_BUSINESS_DOMAIN_NAME, domainNameProblem } from '../../../../services/businessOntology';
import { useBreakpoint } from '../../../../ui';

export interface RenameDomainDialogProps {
  /** The domain to rename; null: closed. */
  domain: string | null;
  /** Every domain of the ontology. */
  domains: readonly string[];
  busy: boolean;
  onClose: () => void;
  onRename: (to: string) => void;
}

export function RenameDomainDialog({ domain, domains, busy, onClose, onRename }: RenameDomainDialogProps) {
  const { isPhone } = useBreakpoint();
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (domain === null) return;
    setName(domain);
    setTouched(false);
  }, [domain]);

  const trimmed = name.trim();
  const problem = domainNameProblem(name);
  const unchanged = trimmed === domain;
  const other = domains.find((d) => d !== domain && d.toLowerCase() === trimmed.toLowerCase());

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (problem || unchanged || busy) return;
    onRename(other ?? trimmed);
  };

  return (
    <Dialog open={domain !== null} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" fullScreen={isPhone} aria-labelledby="rename-domain-title">
      <form onSubmit={submit} noValidate>
        <DialogTitle id="rename-domain-title" sx={{ overflowWrap: 'anywhere' }}>
          {`Rename ${domain ?? ''}`}
        </DialogTitle>
        <DialogContent sx={{ pt: '8px !important' }}>
          <TextField
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            required
            fullWidth
            disabled={busy}
            error={touched && Boolean(problem)}
            helperText={
              (touched && problem) ||
              (other ? `${other} is already a domain. Saving merges the two: every concept moves to ${other}.` : `Its concepts keep the domain under the new name. ${trimmed.length} of ${MAX_BUSINESS_DOMAIN_NAME} characters`)
            }
            inputProps={{ maxLength: MAX_BUSINESS_DOMAIN_NAME + 20 }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={busy || unchanged}>
            {other ? 'Merge' : 'Rename'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
