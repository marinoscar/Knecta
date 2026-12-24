import AutorenewIcon from '@mui/icons-material/Autorenew';
import BlockIcon from '@mui/icons-material/Block';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import EditNoteIcon from '@mui/icons-material/EditNote';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlined';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import HourglassEmptyIcon from '@mui/icons-material/HourglassEmpty';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { Chip } from '@mui/material';
import type { ElementType } from 'react';

export type StatusColor = 'default' | 'info' | 'warning' | 'success' | 'error';

/**
 * Every status the app's resources report (semantic models, their runs,
 * ontologies, data imports and their runs), in one table, so the same word
 * looks the same on every page. The in-progress phases of a run ("parsing",
 * "uploading") read as running. Access tokens report active, expired and revoked.
 * The Ontology Doctor's severities are breaking, degraded, inconclusive and info,
 * and its verdicts healthy, needs_attention and needs_treatment.
 */
export type KnownStatus =
  | 'draft'
  | 'pending'
  | 'queued'
  | 'planning'
  | 'running'
  | 'in_progress'
  | 'generating'
  | 'executing'
  | 'creating'
  | 'rebuilding'
  | 'retrying'
  | 'deleting'
  | 'deletion_stopped'
  | 'importing'
  | 'parsing'
  | 'converting'
  | 'uploading'
  | 'connecting'
  | 'completed'
  | 'complete'
  | 'succeeded'
  | 'ready'
  | 'partial'
  | 'failed'
  | 'error'
  | 'cancelled'
  | 'active'
  | 'expired'
  | 'revoked'
  | 'breaking'
  | 'degraded'
  | 'inconclusive'
  | 'info'
  | 'healthy'
  | 'needs_attention'
  | 'needs_treatment';

type Tone = 'waiting' | 'live' | 'done' | 'partial' | 'failed' | 'stopped' | 'draft' | 'unknown' | 'note';

const TONE: Record<KnownStatus, Tone> = {
  draft: 'draft',
  pending: 'waiting',
  queued: 'waiting',
  planning: 'live',
  running: 'live',
  in_progress: 'live',
  generating: 'live',
  executing: 'live',
  creating: 'live',
  rebuilding: 'live',
  retrying: 'live',
  deleting: 'live',
  deletion_stopped: 'failed',
  importing: 'live',
  parsing: 'live',
  converting: 'live',
  uploading: 'live',
  connecting: 'live',
  completed: 'done',
  complete: 'done',
  succeeded: 'done',
  ready: 'done',
  partial: 'partial',
  failed: 'failed',
  error: 'failed',
  cancelled: 'stopped',
  active: 'done',
  expired: 'stopped',
  revoked: 'failed',
  breaking: 'failed',
  degraded: 'partial',
  inconclusive: 'unknown',
  info: 'note',
  healthy: 'done',
  needs_attention: 'partial',
  needs_treatment: 'failed',
};

const TONE_COLOR: Record<Tone, StatusColor> = {
  draft: 'default',
  waiting: 'default',
  live: 'info',
  done: 'success',
  partial: 'warning',
  failed: 'error',
  stopped: 'default',
  unknown: 'default',
  note: 'info',
};

/** The icon of each tone, so colour is never the only signal. */
const TONE_ICON: Record<Tone, ElementType> = {
  draft: EditNoteIcon,
  waiting: HourglassEmptyIcon,
  live: AutorenewIcon,
  done: CheckCircleOutlineIcon,
  partial: WarningAmberIcon,
  failed: ErrorOutlineIcon,
  stopped: BlockIcon,
  unknown: HelpOutlineIcon,
  note: InfoOutlinedIcon,
};

function isKnown(status: string): status is KnownStatus {
  return Object.prototype.hasOwnProperty.call(TONE, status);
}

export const STATUS_COLOR = Object.fromEntries(Object.entries(TONE).map(([s, tone]) => [s, TONE_COLOR[tone]])) as Record<KnownStatus, StatusColor>;
export const STATUS_ICON = Object.fromEntries(Object.entries(TONE).map(([s, tone]) => [s, TONE_ICON[tone]])) as Record<KnownStatus, ElementType>;

/** A status in words: "in_progress" reads "In progress". Unknown ones are humanised the same way. */
export function statusLabel(status: string): string {
  const words = status.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1).toLowerCase() : status;
}

/** The work is not over: waiting to start or under way. */
export function isLive(status: string): boolean {
  return isKnown(status) && (TONE[status] === 'live' || TONE[status] === 'waiting');
}

/** The work is over, whichever way it ended. */
export function isTerminal(status: string): boolean {
  return isKnown(status) && ['done', 'partial', 'failed', 'stopped'].includes(TONE[status]);
}

export interface StatusChipProps {
  /** A status; an unknown one renders a default chip with its raw text. */
  status: KnownStatus | string;
  size?: 'small' | 'medium';
  /** Words to show instead of the status's own ("Web and API match"); the tone and icon still come from `status`. */
  label?: string;
}

/** A status as a chip: a colour, an icon and words. */
export function StatusChip({ status, size = 'small', label }: StatusChipProps) {
  const known = isKnown(status) ? status : null;
  const Icon = known ? STATUS_ICON[known] : null;
  return (
    <Chip
      size={size}
      color={known ? STATUS_COLOR[known] : 'default'}
      icon={Icon ? <Icon data-testid={`status-icon-${status}`} aria-hidden /> : undefined}
      label={label ?? (known ? statusLabel(status) : status)}
      data-status={status}
      sx={{ maxWidth: '100%', flexShrink: 0 }}
    />
  );
}
