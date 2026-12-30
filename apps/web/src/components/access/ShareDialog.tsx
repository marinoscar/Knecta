import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  MenuItem,
  Skeleton,
  Snackbar,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Close as RemoveIcon, PublicOutlined } from '@mui/icons-material';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { useAuth } from '../../contexts/AuthContext';
import { deleteGrant, getSharing, putGrant, type AccessGrant, type AccessSubject, type SharingState } from '../../services/access';
import type { GrantLevel, ItemAccess, SharedItemType } from '../../types';
import { ErrorBanner, useBreakpoint, useConfirm } from '../../ui';
import { LEVEL_LABEL } from './AccessChip';
import { PrincipalAvatar, PrincipalRow, subjectDetail } from './PrincipalParts';
import { SubjectSearch } from './SubjectSearch';

interface Kind {
  title: string;
  /** The title of the dialog, when it is not "Share <kind> <name>". */
  heading?: (name: string) => string;
  /** What a person or group can be given; with one level there is nothing to choose. */
  levels: readonly GrantLevel[];
  /** Whether such an item has an owner, who has a row of their own. */
  owned: boolean;
  /** What people who get access will see: the texts are approved (docs/ux/mocks/access-control). */
  note: string;
  /** The question before it is shared with everyone, when "see" is not the word. */
  everyoneQuestion?: string;
}

/** Everything that differs between the kinds of items that are shared. */
export const KINDS: Record<SharedItemType, Kind> = {
  connection: {
    title: 'connection',
    levels: ['use'],
    owned: true,
    note: 'People who can use this connection can browse every table its login can read, and build semantic models on it. They never see the password.',
  },
  semantic_model: {
    title: 'semantic model',
    levels: ['use', 'edit'],
    owned: true,
    note: 'Can use: view it and build ontologies on it, which can answer from any data it reaches. Can edit: also change it. Adding tables or testing queries also needs access to its connection.',
  },
  ontology: {
    title: 'ontology',
    levels: ['use', 'edit'],
    owned: true,
    note: 'Can use: view it and ask questions. Can edit: also change it. People see its datasets and fields, and answers can include any data this ontology reaches. They don’t need access to the connection.',
  },
  ai_model: {
    title: 'AI model',
    heading: (name) => `Who can use ${name}?`,
    levels: ['use'],
    owned: false,
    note: 'Admins can always use every model.',
    everyoneQuestion: 'Everyone who can sign in to this Knecta can then use it for their questions.',
  },
};

/** "Ontology": the kind as a word of its own. */
export const kindLabel = (type: SharedItemType): string => KINDS[type].title[0].toUpperCase() + KINDS[type].title.slice(1);

/** Room for the longest level, so the selects of the dialog line up. */
const LEVEL_WIDTH = { xs: 118, sm: 132 };
/** The remove button's room, kept in the rows that have none. */
const END_GAP = '40px';
const ROW_SELECT_SX = { width: LEVEL_WIDTH, '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 40 }, fontSize: { xs: 14, sm: 16 } } };

const sharedOf = ({ everyone, grants }: SharingState): ItemAccess['shared'] => (everyone ? 'everyone' : grants?.length ? 'some' : 'private');

export interface ShareDialogProps {
  type: SharedItemType;
  id: string;
  name: string;
  onClose: () => void;
  /** With whom the item is shared after a saved change, for the chip of the list or header behind. */
  onChanged?: (shared: ItemAccess['shared']) => void;
}

/**
 * Who can reach a connection, semantic model, ontology or LLM model, and what they may
 * do. Each change is saved at once; "Done" only closes. Mounted while open.
 */
export function ShareDialog({ type, id, name, onClose, onChanged }: ShareDialogProps) {
  const { isPhone } = useBreakpoint();
  const { user } = useAuth();
  const confirm = useConfirm();
  const titleId = useId();
  const listRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const [sharing, setSharing] = useState<SharingState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [chosen, setChosen] = useState<AccessSubject | null>(null);
  const [level, setLevel] = useState<GrantLevel>(KINDS[type].levels[0]);
  const [adding, setAdding] = useState(false);

  // What the server said last. Changes go out one after the other; what is on
  // screen may be ahead of it until the last one is answered.
  const confirmed = useRef<SharingState | null>(null);
  const pending = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const { title, heading, levels, owned, note, everyoneQuestion = 'Everyone who can sign in to this Knecta will see it.' } = KINDS[type];
  const several = levels.length > 1;

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const state = await getSharing(type, id);
      confirmed.current = state;
      setSharing(state);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Who has access could not be loaded.');
    }
  }, [type, id]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Shows a change, saves it, and puts the row back when it was not saved. True when it was. */
  const change = (shown: ((state: SharingState) => SharingState) | null, save: (state: SharingState) => Promise<SharingState>, done: string): Promise<boolean> => {
    setError(null);
    if (shown) setSharing((state) => state && shown(state));
    pending.current += 1;
    const run = queue.current.then(async () => {
      let ok = false;
      try {
        const state = await save(confirmed.current as SharingState);
        confirmed.current = state;
        ok = true;
        setSaved(done);
        onChanged?.(sharedOf(state));
      } catch (err) {
        setSaved(null);
        setError(err instanceof Error ? err.message : 'The change was not saved. Try again.');
      }
      pending.current -= 1;
      if (pending.current === 0) setSharing(confirmed.current);
      return ok;
    });
    queue.current = run;
    return run;
  };

  const add = async () => {
    if (!chosen || adding) return;
    setAdding(true);
    const { kind, id: subjectId } = chosen;
    if (await change(null, () => putGrant(type, id, { kind, id: subjectId }, level), `Shared with ${chosen.name}`)) setChosen(null);
    setAdding(false);
    searchRef.current?.focus();
  };

  const setGrantLevel = (grant: AccessGrant, next: GrantLevel) =>
    void change(
      (state) => ({ ...state, grants: state.grants?.map((g) => (g.id === grant.id ? { ...g, level: next } : g)) }),
      () => putGrant(type, id, { kind: grant.subject.kind, id: grant.subject.id }, next),
      `${grant.subject.name}: ${LEVEL_LABEL[next]}`,
    );

  const remove = (grant: AccessGrant) => {
    const without = (state: SharingState): SharingState => ({ ...state, grants: state.grants?.filter((g) => g.id !== grant.id) });
    void change(
      without,
      async (state) => {
        await deleteGrant(type, id, grant.id);
        return without(state);
      },
      `${grant.subject.name} no longer has access`,
    );
    // The button that had the focus is gone with its row
    listRef.current?.focus();
  };

  const setEveryone = async (next: GrantLevel | 'none') => {
    if (next === 'none') {
      const without = (state: SharingState): SharingState => ({ ...state, everyone: null, everyoneGrantId: null });
      return change(
        without,
        async (state) => {
          if (state.everyoneGrantId) await deleteGrant(type, id, state.everyoneGrantId);
          return without(state);
        },
        'Everyone else: No access',
      );
    }
    if (
      !sharing?.everyone &&
      !(await confirm({ title: 'Share with everyone?', body: everyoneQuestion, confirmLabel: 'Share with everyone' }))
    ) {
      return false;
    }
    return change((state) => ({ ...state, everyone: next }), () => putGrant(type, id, { kind: 'everyone' }, next), `Everyone else: ${LEVEL_LABEL[next]}`);
  };

  const levelItems = levels.map((l) => (
    <MenuItem key={l} value={l} sx={{ minHeight: 44 }}>
      {LEVEL_LABEL[l]}
    </MenuItem>
  ));

  const owner = sharing?.owner ?? null;
  const ownerIsMe = owner !== null && owner.id === user?.id;
  const ownerName = owner ? (owner.displayName ?? (ownerIsMe ? user?.email : null) ?? 'Name not known') : 'No owner';
  const ownerRow = (
    <PrincipalRow
      avatar={<PrincipalAvatar name={owner ? ownerName : '?'} />}
      name={ownerIsMe ? `${ownerName} (you)` : ownerName}
      secondary={owner ? (ownerIsMe && user?.email !== ownerName ? user?.email : undefined) : 'Administrators manage it'}
      end={
        owner && (
          <Typography variant="body2" color="text.secondary" sx={{ mr: { xs: 0, sm: END_GAP }, px: { xs: 0, sm: 1.75 }, width: { xs: 'auto', sm: LEVEL_WIDTH.sm } }}>
            Owner
          </Typography>
        )
      }
    />
  );

  const grantRow = (grant: AccessGrant) => {
    const { subject } = grant;
    return (
      <PrincipalRow
        key={grant.id}
        avatar={<PrincipalAvatar name={subject.name} group={subject.kind === 'group'} />}
        name={subject.name}
        secondary={subjectDetail(subject)}
        end={
          <>
            {several ? (
              <TextField
                select
                size="small"
                value={grant.level}
                onChange={(e) => setGrantLevel(grant, e.target.value as GrantLevel)}
                SelectProps={{ inputProps: { 'aria-label': `Access of ${subject.name}` } }}
                sx={ROW_SELECT_SX}
              >
                {levelItems}
              </TextField>
            ) : (
              <Box sx={{ width: LEVEL_WIDTH, pl: 1.75 }}>
                <Chip size="small" variant="outlined" label={LEVEL_LABEL[grant.level]} />
              </Box>
            )}
            <Tooltip title={`Remove ${subject.name}`}>
              <IconButton
                aria-label={`Remove ${subject.name}`}
                onClick={() => remove(grant)}
                sx={{ width: { xs: 44, sm: 36 }, height: { xs: 44, sm: 36 }, mr: { xs: -1, sm: 0 } }}
              >
                <RemoveIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </>
        }
      />
    );
  };

  const content = !sharing ? (
    <Box role="status" aria-label="Loading who has access" sx={{ pt: 1 }}>
      <Skeleton variant="rounded" height={44} />
      <Skeleton variant="rounded" height={160} sx={{ mt: 3 }} />
    </Box>
  ) : !sharing.canShare ? (
    <Alert severity="info">You can no longer share this {title}.</Alert>
  ) : (
    <>
      {sharing.isDefault && (
        <Alert severity="info" role="note" sx={{ mb: 1.5 }}>
          This is the default model, so everyone can use it now. What you set here counts once another model is the default.
        </Alert>
      )}
      {/* The top padding keeps the field's label inside the scrolling content. */}
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: { xs: 1.5, sm: 1 }, pt: 1 }}>
        <SubjectSearch
          value={chosen}
          onChange={setChosen}
          isTaken={(s) => (s.kind === 'user' && s.id === owner?.id) || !!sharing.grants?.some((g) => g.subject.kind === s.kind && g.subject.id === s.id)}
          inputRef={searchRef}
        />
        <Box sx={{ display: 'flex', gap: 1 }}>
          {several && (
            <TextField
              select
              size="small"
              label="Access"
              value={level}
              onChange={(e) => setLevel(e.target.value as GrantLevel)}
              sx={{ width: { xs: 'auto', sm: LEVEL_WIDTH.sm }, flexGrow: { xs: 1, sm: 0 }, '& .MuiInputBase-root': { minHeight: 44 } }}
            >
              {levelItems}
            </TextField>
          )}
          <Button variant="contained" onClick={() => void add()} disabled={!chosen || adding} sx={{ minHeight: 44, flexGrow: { xs: several ? 0 : 1, sm: 0 } }}>
            Add
          </Button>
        </Box>
      </Box>
      {error && (
        <Alert severity="error" onClose={() => setError(null)} sx={{ mt: 2 }}>
          {error}
        </Alert>
      )}

      <Typography ref={listRef} tabIndex={-1} variant="subtitle2" component="h3" sx={{ mt: 3, mb: 0.5, outline: 'none' }}>
        People with access
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0 }}>
        {owned && ownerRow}
        {sharing.grants?.map(grantRow)}
        <Divider component="li" aria-hidden sx={{ my: 0.5 }} />
        <PrincipalRow
          avatar={
            <Avatar aria-hidden sx={{ width: 36, height: 36, bgcolor: 'primary.main', color: 'primary.contrastText' }}>
              <PublicOutlined sx={{ fontSize: 21 }} />
            </Avatar>
          }
          name="Everyone else"
          secondary="Anyone who can sign in to Knecta"
          end={
            <TextField
              select
              size="small"
              value={sharing.everyone ?? 'none'}
              onChange={(e) => void setEveryone(e.target.value as GrantLevel | 'none')}
              SelectProps={{ inputProps: { 'aria-label': 'Access of everyone else' } }}
              sx={{ ...ROW_SELECT_SX, mr: END_GAP }}
            >
              <MenuItem value="none" sx={{ minHeight: 44 }}>
                No access
              </MenuItem>
              {levelItems}
            </TextField>
          }
        />
      </Box>

      <Alert severity="info" role="note" sx={{ mt: 2 }}>
        {note}
      </Alert>
    </>
  );

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby={titleId}>
      <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
        {heading ? heading(name) : `Share ${title} “${name}”`}
      </DialogTitle>
      <DialogContent>{loadError ? <ErrorBanner error={loadError} onRetry={() => void load()} /> : content}</DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button variant="contained" onClick={onClose} fullWidth={isPhone} sx={{ minHeight: 44 }}>
          Done
        </Button>
      </DialogActions>
      {/* Inside the dialog, so that a screen reader hears it while the dialog is open */}
      <Snackbar
        open={saved !== null}
        autoHideDuration={4000}
        onClose={(_, reason) => reason !== 'clickaway' && setSaved(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="success" onClose={() => setSaved(null)}>
          {saved}
        </Alert>
      </Snackbar>
    </Dialog>
  );
}
