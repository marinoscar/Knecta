// Sets or clears the daily token cap of one person (mock 04 of
// docs/ux/mocks/ai-usage, #995). It saves the cap itself; the caller refreshes
// its own data in `onSaved`. Opened from Administration > Users.
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { useEffect, useId, useState, type FormEvent } from 'react';

import { dailyTokenCapError, parseWholeNumber } from '../../../config/aiUsageLimits';
import { usePermissions } from '../../../hooks/usePermissions';
import { AI_USAGE_PERMISSION, getUserBudget } from '../../../services/aiUsage';
import { api, updateUser } from '../../../services/api';
import { hasErrorStatus } from '../../../services/errorCodes';
import type { SystemSettings } from '../../../types';
import type { TokenBudget } from '../../../types/aiUsage';
import { useBreakpoint } from '../../../ui';
import { formatTokensFull } from '../../../utils/formatTokens';
import { WholeNumberField } from '../WholeNumberField';

export interface DailyTokenCapDialogProps {
  open: boolean;
  user: { id: string; email: string; displayName: string | null; dailyTokenCap: number | null };
  onClose: () => void;
  /** The cap that was stored; null: no cap of their own. */
  onSaved: (cap: number | null) => void;
}

export function DailyTokenCapDialog({ open, user, onClose, onSaved }: DailyTokenCapDialogProps) {
  const { isPhone } = useBreakpoint();
  const { hasPermission } = usePermissions();
  const canReadUsage = hasPermission(AI_USAGE_PERMISSION);
  const canReadSettings = hasPermission('system_settings:read');
  const titleId = useId();
  const [text, setText] = useState('');
  const [budget, setBudget] = useState<TokenBudget | null>(null);
  const [defaultCap, setDefaultCap] = useState<number | null>(null);
  /** The API's sentence about the value, shown under the field until it changes. */
  const [refused, setRefused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setText(user.dailyTokenCap === null ? '' : String(user.dailyTokenCap));
    setBudget(null);
    setDefaultCap(null);
    setRefused(null);
    setError(null);
    setSaving(false);
    let live = true;
    const load = async () => {
      const read = canReadUsage ? await getUserBudget(user.id).catch(() => null) : null;
      if (!live) return;
      setBudget(read);
      if (read && read.source !== 'user') {
        setDefaultCap(read.source === 'default' ? read.limit : null);
        return;
      }
      // The budget of a person with their own cap does not say what applies once it is cleared.
      const settings = canReadSettings ? await api.get<SystemSettings>('/system-settings').catch(() => null) : null;
      if (live) setDefaultCap(settings?.aiUsage?.defaultDailyTokenCap ?? null);
    };
    void load();
    return () => {
      live = false;
    };
  }, [open, user.id, user.dailyTokenCap, canReadUsage, canReadSettings]);

  const invalid = dailyTokenCapError(text);
  const empty = text.trim() === '';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // Opened from another form, the dialog must not submit that one too.
    e.stopPropagation();
    if (saving || invalid) return;
    const cap = empty ? null : parseWholeNumber(text);
    setSaving(true);
    setRefused(null);
    setError(null);
    try {
      await updateUser(user.id, { dailyTokenCap: cap });
      onSaved(cap);
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "Couldn't save the daily token cap.";
      if (hasErrorStatus(err, 400)) setRefused(message);
      else setError(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="xs" fullScreen={isPhone} aria-labelledby={titleId}>
      <form onSubmit={submit} noValidate>
        <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
          Daily token cap for {user.displayName || user.email}
        </DialogTitle>
        <DialogContent>
          {error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}
          <WholeNumberField
            label="Tokens per day"
            value={text}
            onChange={(next) => {
              setText(next);
              setRefused(null);
            }}
            disabled={saving}
            error={invalid !== null || refused !== null}
            helperText={invalid ?? refused ?? 'Leave empty for no limit. Every token type counts. A change takes effect at once.'}
            fullWidth
            sx={{ mt: 1 }}
          />
          {empty && defaultCap !== null && (
            <Typography variant="body2" sx={{ mt: 2 }}>
              Without a cap of their own, the default cap of {formatTokensFull(defaultCap)} tokens applies.
            </Typography>
          )}
          {budget && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
              Used today: {formatTokensFull(budget.used)} tokens. The count starts again at 12:00 AM UTC.
            </Typography>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1 }}>
          <Button onClick={onClose} disabled={saving} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={saving || invalid !== null} fullWidth={isPhone} sx={{ minHeight: 44, ml: { xs: '0 !important', sm: 1 } }}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
