import { Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import { useId, useState } from 'react';

import { changeOwner, searchActivePeople, type AccessSubject } from '../../services/access';
import type { ItemOwner, SharedItemType } from '../../types';
import { useBreakpoint } from '../../ui';
import { SubjectSearch } from './SubjectSearch';

export interface ChangeOwnerDialogProps {
  type: SharedItemType;
  id: string;
  name: string;
  owner: ItemOwner | null;
  onClose: () => void;
  onChanged: (newOwner: AccessSubject) => void;
}

/** Gives an item to another person; administrators only. Mounted while open. */
export function ChangeOwnerDialog({ type, id, name, owner, onClose, onChanged }: ChangeOwnerDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const [chosen, setChosen] = useState<AccessSubject | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!chosen) return;
    setSaving(true);
    setError(null);
    try {
      await changeOwner(type, id, chosen.id);
      onChanged(chosen);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The owner was not changed. Try again.');
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby={titleId}>
      <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
        Change the owner of “{name}”?
      </DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2.5 }}>Use this when someone leaves or changes teams. Access already granted stays as it is.</DialogContentText>
        <SubjectSearch
          label="New owner"
          value={chosen}
          onChange={setChosen}
          search={searchActivePeople}
          isTaken={(person) => person.id === owner?.id}
          takenText="This person owns it already."
          noneText="No active person found."
          helperText={owner ? `The current owner is ${owner.displayName ?? 'a person without a name'}.` : 'It has no owner now. Administrators manage it.'}
        />
        {error && (
          <Alert severity="error" onClose={() => setError(null)} sx={{ mt: 2 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={saving} sx={{ minHeight: 44 }}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={!chosen || saving} sx={{ minHeight: 44 }}>
          {saving ? 'Saving…' : 'Change owner'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
