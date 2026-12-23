/**
 * Pieces the authoring editors share (#618): the AI button and its note, the
 * check status chip and the frame of a check result. Colour is never the only
 * signal: each carries an icon and words.
 */
import { Box, Button, CircularProgress, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import {
  AutoAwesome as AiIcon,
  CheckCircleOutline as PassedIcon,
  ErrorOutline as FailedIcon,
  HelpOutline as InconclusiveIcon,
} from '@mui/icons-material';
import type { ReactNode } from 'react';
import type { CheckStatus } from '../../../services/semanticModelElements';
import { StatusChip, useBreakpoint } from '../../../ui';

const CHECK_CHIP: Record<CheckStatus, { status: string; label: string }> = {
  passed: { status: 'completed', label: 'Check passed' },
  failed: { status: 'failed', label: 'Check failed' },
  inconclusive: { status: 'needs_attention', label: 'Could not be checked' },
  not_checked: { status: 'inconclusive', label: 'Not checked' },
};

/** "Check passed", "Check failed", "Could not be checked" or "Not checked". */
export function CheckChip({ status }: { status: CheckStatus }) {
  return <StatusChip status={CHECK_CHIP[status].status} label={CHECK_CHIP[status].label} />;
}

export interface AiButtonProps {
  /** "Suggest with AI". */
  label: string;
  onClick: () => void;
  /** Its panel is open: copper outline. */
  active?: boolean;
  loading?: boolean;
  disabled?: boolean;
  /** Shows "AI" only, with `label` as the accessible name (a phone's header). */
  short?: boolean;
}

/** Asks the AI to fill the form. Show it only when `useAiAvailable` says so. */
export function AiButton({ label, onClick, active = false, loading = false, disabled = false, short = false }: AiButtonProps) {
  const { isPhone } = useBreakpoint();
  return (
    <Button
      variant="outlined"
      color={active ? 'secondary' : 'primary'}
      startIcon={loading ? <CircularProgress size={16} color="inherit" /> : <AiIcon fontSize="small" aria-hidden />}
      onClick={onClick}
      disabled={disabled || loading}
      aria-label={short ? label : undefined}
      sx={{ minHeight: isPhone ? 44 : 36, textTransform: 'none', flexShrink: 0 }}
    >
      {short ? 'AI' : label}
    </Button>
  );
}

/** "Drafted by AI", until a person edits the draft. */
export function AiDraftNote() {
  return (
    <Box
      role="status"
      sx={{
        display: 'flex',
        gap: 1.25,
        alignItems: 'center',
        border: 1,
        borderColor: 'secondary.main',
        borderRadius: 1,
        px: 1.5,
        py: 1,
        bgcolor: (t: Theme) => alpha(t.palette.secondary.main, 0.12),
      }}
    >
      <AiIcon color="secondary" fontSize="small" aria-hidden />
      <Typography variant="body2">
        <strong>Drafted by AI.</strong> Read it before you save. Nothing is stored until you press Save.
      </Typography>
    </Box>
  );
}

const CARD_TONE = {
  passed: { color: 'success', Icon: PassedIcon },
  failed: { color: 'error', Icon: FailedIcon },
  inconclusive: { color: 'warning', Icon: InconclusiveIcon },
} as const;

export interface CheckResultCardProps {
  status: 'passed' | 'failed' | 'inconclusive';
  /** "Check passed", or "Check failed: only 31% of the values are found". */
  title: string;
  /** "Checked just now on the warehouse, read-only". */
  note?: ReactNode;
  children?: ReactNode;
}

/** The frame of a check result; each kind of element fills in its own evidence. */
export function CheckResultCard({ status, title, note, children }: CheckResultCardProps) {
  const { color, Icon } = CARD_TONE[status];
  return (
    <Box
      component="section"
      aria-label="Check result"
      data-check={status}
      sx={{ border: 1, borderColor: `${color}.main`, borderRadius: 1, p: 2, minWidth: 0, bgcolor: (t: Theme) => alpha(t.palette[color].main, 0.1) }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.25 }}>
        <Icon color={color} aria-hidden />
        <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, flex: '1 1 0', minWidth: 160, overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        {note && (
          <Typography variant="body2" color="text.secondary">
            {note}
          </Typography>
        )}
      </Box>
      {children && <Box sx={{ mt: 1.5 }}>{children}</Box>}
    </Box>
  );
}
