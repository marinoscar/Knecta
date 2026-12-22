/**
 * Pick one domain from a list (SMQ.21): the target of "Merge into…" and of
 * "Move selected to…". A radio list, so it works by touch and keyboard.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, FormControlLabel, Radio, RadioGroup } from '@mui/material';
import { useBreakpoint } from '../../../ui';
import { UNASSIGNED_LABEL } from './DomainParts';

export interface PickDomainDialogProps {
  open: boolean;
  title: string;
  body?: ReactNode;
  /** The domains to offer. */
  domains: readonly string[];
  /** Also offer "Unassigned" (answers `null`). */
  allowUnassigned?: boolean;
  confirmLabel: string;
  busy: boolean;
  onClose: () => void;
  onPick: (domain: string | null) => void;
}

/** The radio value of "Unassigned": no domain name is empty. */
const NONE = '';

export function PickDomainDialog({ open, title, body, domains, allowUnassigned = false, confirmLabel, busy, onClose, onPick }: PickDomainDialogProps) {
  const { isPhone } = useBreakpoint();
  const [value, setValue] = useState<string | null>(null);

  useEffect(() => {
    if (open) setValue(null);
  }, [open]);

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" fullScreen={isPhone} aria-labelledby="pick-domain-title">
      <DialogTitle id="pick-domain-title" sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent>
        {body && <DialogContentText sx={{ mb: 1, overflowWrap: 'anywhere' }}>{body}</DialogContentText>}
        <RadioGroup aria-labelledby="pick-domain-title" value={value ?? '\u0000'} onChange={(e) => setValue(e.target.value)}>
          {domains.map((d) => (
            <FormControlLabel key={d} value={d} control={<Radio />} label={d} sx={{ minHeight: 44, overflowWrap: 'anywhere' }} />
          ))}
          {allowUnassigned && <FormControlLabel value={NONE} control={<Radio />} label={UNASSIGNED_LABEL} sx={{ minHeight: 44, color: 'text.secondary' }} />}
        </RadioGroup>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" disabled={busy || value === null} onClick={() => onPick(value === NONE ? null : value)}>
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
