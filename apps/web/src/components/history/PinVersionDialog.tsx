// The name of a pinned version (#1174). The name is the person's own text: it
// goes to the API and nowhere else.
import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, TextField } from '@mui/material';
import { useEffect, useId, useState, type FormEvent } from 'react';

import { PIN_NAME_MAX, pinHistoryVersion, type HistoryPin, type HistorySubject } from '../../services/changeHistory';
import { PIN_NAME_INVALID, hasErrorCode } from '../../services/errorCodes';
import { ErrorBanner, useBreakpoint } from '../../ui';

export interface PinVersionDialogProps {
  open: boolean;
  subject: HistorySubject;
  version: number;
  /** The name it has, to change it. */
  current?: string;
  onClose: () => void;
  onPinned: (pin: HistoryPin) => void;
}

const FORMAT = `Use 1 to ${PIN_NAME_MAX} characters, on one line.`;
const lengthOf = (name: string) => [...name].length;
// eslint-disable-next-line no-control-regex
const isValid = (name: string) => lengthOf(name) >= 1 && lengthOf(name) <= PIN_NAME_MAX && !/[\u0000-\u001f\u007f-\u009f]/.test(name);

export function PinVersionDialog({ open, subject, version, current, onClose, onPinned }: PinVersionDialogProps) {
  const { isPhone } = useBreakpoint();
  const id = useId();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(current ?? '');
    setInvalid(false);
    setError(null);
  }, [open, current]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!isValid(trimmed)) return setInvalid(true);
    setSaving(true);
    setError(null);
    try {
      const { pin } = await pinHistoryVersion(subject, version, trimmed);
      onPinned(pin);
    } catch (err) {
      if (hasErrorCode(err, PIN_NAME_INVALID)) setInvalid(true);
      else setError(err instanceof Error && err.message ? err.message : 'The version was not pinned');
    } finally {
      setSaving(false);
    }
  };

  const button = { width: { xs: '100%', sm: 'auto' }, minHeight: { xs: 44, sm: 'auto' } } as const;
  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby={id}>
      <form onSubmit={(e) => void save(e)} noValidate>
        <DialogTitle id={id}>{current === undefined ? `Pin version ${version}` : `Rename the pin of version ${version}`}</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>A pinned version is never deleted because of its age. Give it a name that says why you keep it.</DialogContentText>
          <ErrorBanner error={error} />
          <TextField
            label="Name"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setInvalid(false);
            }}
            autoFocus
            fullWidth
            required
            disabled={saving}
            error={invalid}
            helperText={invalid ? FORMAT : `${lengthOf(name.trim())} of ${PIN_NAME_MAX}. For example: Before year-end changes`}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1, flexDirection: isPhone ? 'column-reverse' : 'row', '& > :not(style) ~ :not(style)': { ml: { xs: 0, sm: 1 } } }}>
          <Button onClick={onClose} disabled={saving} sx={button}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={saving || name.trim() === ''} sx={button}>
            {saving ? 'Saving…' : current === undefined ? 'Pin version' : 'Save'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
