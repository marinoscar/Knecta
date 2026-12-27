/**
 * What the two restore dialogs share (#1175): where the older state comes
 * from, the preview or why there is none, "What else it touches", the reason
 * and the buttons. Full screen on a phone.
 */
import { Alert, AlertTitle, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material';
import { useId, type ReactNode } from 'react';

import { RESTORE_REASON_MAX, type HistoryVersion, type RestoreImpact, type RestoreRefusal } from '../../services/changeHistory';
import { CardSkeleton, DateTime, ErrorBanner, formatUtc, useBreakpoint } from '../../ui';
import { impactTouches, refusalText, type RestoreOf, type Touch } from './restoreText';
import type { RestoreFlow } from './useRestoreFlow';
import { SUBJECT_NOUN, actorName } from './versionSentence';

export function RestoreHeading({ children }: { children: ReactNode }) {
  return (
    <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, mb: 1 }}>
      {children}
    </Typography>
  );
}

/** Chip, name and sentence, divided by lines. */
export function TouchList({ touches, label }: { touches: readonly Touch[]; label: string }) {
  return (
    <Box component="ul" aria-label={label} sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {touches.map(({ key, tone, chip, title, text }) => (
        <Box
          component="li"
          key={key}
          sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: 'flex-start', columnGap: 2, rowGap: 0.75, py: 1.5, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0, pt: 0.5 } }}
        >
          <Box sx={{ width: { sm: 120 }, flexShrink: 0 }}>
            <Chip size="small" variant="outlined" color={tone} label={chip} />
          </Box>
          <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {title}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {text}
            </Typography>
          </Box>
        </Box>
      ))}
    </Box>
  );
}

export function WhatElse({ impact, of }: { impact: RestoreImpact; of: RestoreOf }) {
  const touches = impactTouches(impact, of);
  return (
    <Box component="section">
      <RestoreHeading>What else it touches</RestoreHeading>
      {touches.length > 0 ? (
        <TouchList touches={touches} label="What else it touches" />
      ) : (
        <Typography variant="body2" color="text.secondary">
          Nothing else that Knecta knows of.
        </Typography>
      )}
    </Box>
  );
}

function Refusals({ refusals, of }: { refusals: readonly RestoreRefusal[]; of: RestoreOf }) {
  if (refusals.length === 0) return null;
  const texts = refusals.map((r) => refusalText(r, of));
  return (
    <Alert severity="warning" role="alert" sx={{ overflowWrap: 'anywhere' }}>
      <AlertTitle>This cannot be restored</AlertTitle>
      {texts.length === 1 ? (
        texts[0]
      ) : (
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
          {texts.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </Box>
      )}
    </Alert>
  );
}

/** Who made the older version, and when; what is known of it. */
export type RestoreFrom = Pick<HistoryVersion, 'createdAt' | 'actor' | 'action'>;

export interface RestoreFrameProps<P> {
  open: boolean;
  title: ReactNode;
  of: RestoreOf;
  from?: RestoreFrom;
  flow: RestoreFlow<P>;
  /** Of a loaded preview. */
  children: (preview: P) => ReactNode;
  /** What the person can choose, above the preview: it stays while another one is made. */
  options?: ReactNode;
  reason: string;
  onReason: (reason: string) => void;
  onClose: () => void;
  /** A whole restore undoes the work of others: its button warns. */
  color?: 'primary' | 'warning';
  /** Between Cancel and the restore. */
  other?: (preview: P, sx: object) => ReactNode;
}

const button = { width: { xs: '100%', sm: 'auto' }, minHeight: { xs: 44, sm: 36 } } as const;

export function RestoreFrame<P extends { canRestore: boolean; refusals: RestoreRefusal[]; nextVersion: number }>({
  open,
  title,
  of,
  from,
  flow,
  children,
  options,
  reason,
  onReason,
  onClose,
  color = 'primary',
  other,
}: RestoreFrameProps<P>) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const { preview, loading, saving, error, changed } = flow;
  const refusals = flow.refusals.length > 0 ? flow.refusals : preview && !preview.canRestore ? preview.refusals : [];
  const allowed = preview !== null && preview.canRestore && flow.refusals.length === 0;
  const length = [...reason.trim()].length;
  const tooLong = length > RESTORE_REASON_MAX;

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullScreen={isPhone} fullWidth maxWidth="md" scroll="paper" aria-labelledby={titleId}>
      <DialogTitle id={titleId} sx={{ pb: 0.5, overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }} aria-busy={loading || saving}>
        <Typography variant="body2" color="text.secondary" component="div">
          From version {of.version}
          {from && (
            <>
              {' '}
              · {actorName(from)} · <DateTime value={from.createdAt} /> ({formatUtc(from.createdAt)})
            </>
          )}
        </Typography>
        <Typography variant="body2">Nothing has changed yet.</Typography>
        {changed && (
          <Alert severity="info" role="status">
            Someone changed this {SUBJECT_NOUN[of.layer]} in the meantime. Nothing was restored.{preview && ' This is a new preview, made with how it is now.'}
          </Alert>
        )}
        {error && <ErrorBanner error={error} onRetry={flow.look} retryLabel="Look again" />}
        {loading && (
          <Box role="status" aria-label="Making the preview">
            <CardSkeleton rows={5} />
          </Box>
        )}
        <Refusals refusals={refusals} of={of} />
        {options}
        {preview && children(preview)}
        {allowed && (
          <TextField
            label="Reason (optional, shown in the history)"
            value={reason}
            onChange={(e) => onReason(e.target.value)}
            disabled={saving}
            multiline
            maxRows={4}
            fullWidth
            error={tooLong}
            helperText={`${length} of ${RESTORE_REASON_MAX}`}
          />
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2, gap: 1, flexDirection: isPhone ? 'column-reverse' : 'row', '& > :not(style) ~ :not(style)': { ml: { xs: 0, sm: 1 } } }}>
        <Button onClick={onClose} disabled={saving} sx={button}>
          {allowed || loading ? 'Cancel' : 'Close'}
        </Button>
        {preview && other?.(preview, button)}
        {(preview || loading) && (
          <Button variant="contained" color={color} onClick={flow.confirm} disabled={!allowed || saving || tooLong} sx={button}>
            {saving ? 'Restoring…' : preview ? `Restore as version ${preview.nextVersion}` : 'Restore'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
