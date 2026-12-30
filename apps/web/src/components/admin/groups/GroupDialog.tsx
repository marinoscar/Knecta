import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField } from '@mui/material';
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';

import type { AccessSubject } from '../../../services/access';
import { GROUP_DESCRIPTION_MAX, GROUP_NAME_MAX, createGroup, getGroup, setGroupMembers, updateGroup, type GroupRow } from '../../../services/groups';
import { ErrorBanner, ListSkeleton, useBreakpoint } from '../../../ui';
import { MembersField } from './MembersField';

export interface GroupDialogProps {
  /** The group to change; none for a new one. */
  group?: GroupRow;
  onClose: () => void;
  onSaved: (message: string) => void;
}

interface Stored {
  name: string;
  description: string;
  members: AccessSubject[];
}

const NEW: Stored = { name: '', description: '', members: [] };

/** Creates a group, or changes its name, description and members. Mounted while open. */
export function GroupDialog({ group, onClose, onSaved }: GroupDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const id = group?.id;
  // A row has only the first members, so a group is read before it can be changed
  const [stored, setStored] = useState<Stored | null>(id ? null : NEW);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [members, setMembers] = useState<AccessSubject[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoadError(null);
    try {
      const found = await getGroup(id);
      const next: Stored = {
        name: found.name,
        description: found.description ?? '',
        members: found.members.map((m) => ({ kind: 'user', id: m.id, name: `${m.displayName ?? m.email}${m.isActive ? '' : ' (disabled)'}`, detail: m.email })),
      };
      setStored(next);
      setName(next.name);
      setDescription(next.description);
      setMembers(next.members);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'The group could not be loaded.');
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!stored || !name.trim()) return;
    setSaving(true);
    setError(null);
    const memberIds = members.map((m) => m.id);
    const text = { name: name.trim(), description: description.trim() || null };
    try {
      if (!id) {
        await createGroup({ ...text, memberIds });
        return onSaved(`Group “${text.name}” created`);
      }
      if (text.name !== stored.name || (text.description ?? '') !== stored.description) await updateGroup(id, text);
      const before = new Set(stored.members.map((m) => m.id));
      if (before.size !== memberIds.length || memberIds.some((m) => !before.has(m))) await setGroupMembers(id, memberIds);
      onSaved(`Group “${text.name}” saved`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The group was not saved. Try again.');
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby={titleId}>
      {/* The form is the scrolling column of the dialog, so that its buttons stay in sight */}
      <form onSubmit={(e) => void save(e)} noValidate style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flexGrow: 1 }}>
        <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
          {group ? `Edit group “${group.name}”` : 'New group'}
        </DialogTitle>
        <DialogContent>
          {loadError ? (
            <ErrorBanner error={loadError} onRetry={() => void load()} />
          ) : !stored ? (
            <ListSkeleton rows={3} />
          ) : (
            <Stack spacing={2.5} sx={{ pt: 1 }}>
              <TextField label="Name" required autoFocus value={name} onChange={(e) => setName(e.target.value)} disabled={saving} inputProps={{ maxLength: GROUP_NAME_MAX }} />
              <TextField
                label="Description (optional)"
                multiline
                minRows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={saving}
                inputProps={{ maxLength: GROUP_DESCRIPTION_MAX }}
              />
              <MembersField value={members} onChange={setMembers} disabled={saving} />
              {error && (
                <Alert severity="error" onClose={() => setError(null)}>
                  {error}
                </Alert>
              )}
            </Stack>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={onClose} disabled={saving} sx={{ minHeight: 44 }}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!stored || !name.trim() || saving} sx={{ minHeight: 44 }}>
            {saving ? 'Saving…' : group ? 'Save' : 'Create group'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
