/**
 * Small pieces shared by the review screens of a semantic model (SMQ.11 to
 * SMQ.14): the review status chip and a check outcome. Colour is never the
 * only signal: each carries an icon and words.
 */
import { Fragment } from 'react';
import { Box, Button, Chip, Typography } from '@mui/material';
import {
  CheckCircleOutline as PassedIcon,
  ErrorOutline as FailedIcon,
  HelpOutline as InconclusiveIcon,
  RemoveCircleOutline as NotCheckedIcon,
  HourglassEmpty as WaitingIcon,
  Block as RejectedIcon,
  Undo as ReopenIcon,
  WarningAmber as WarningIcon,
} from '@mui/icons-material';
import type { CheckStatus, ReviewStatus } from '../../../services/semanticModelElements';
import { CHECK_STATUS_COLOR, CHECK_STATUS_LABEL, reviewChip, type CheckOutcomeStatus } from './reasonSentences';

const CHECK_ICON: Record<CheckOutcomeStatus, typeof PassedIcon> = {
  passed: PassedIcon,
  warning: WarningIcon,
  failed: FailedIcon,
  inconclusive: InconclusiveIcon,
  not_checked: NotCheckedIcon,
};

/** "Needs review", "Accepted", "Rejected by checks" or "Rejected", as a chip. */
export function ReviewStatusChip({ reviewStatus, checkStatus }: { reviewStatus: ReviewStatus; checkStatus: CheckStatus }) {
  const chip = reviewChip(reviewStatus, checkStatus);
  const Icon = reviewStatus === 'accepted' ? PassedIcon : reviewStatus === 'rejected' ? (checkStatus === 'failed' ? FailedIcon : RejectedIcon) : WaitingIcon;
  return <Chip size="small" color={chip.color} icon={<Icon aria-hidden />} label={chip.label} data-review={reviewStatus} sx={{ maxWidth: '100%' }} />;
}

/** A check outcome in words with its icon, coloured from the theme. */
export function CheckOutcome({ status }: { status: CheckOutcomeStatus }) {
  const Icon = CHECK_ICON[status];
  const color = CHECK_STATUS_COLOR[status];
  return (
    <Box
      component="span"
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flexShrink: 0, fontWeight: 600, color: color === 'default' ? 'text.secondary' : `${color}.main` }}
    >
      <Icon aria-hidden fontSize="small" />
      <Typography component="span" variant="body2" sx={{ fontWeight: 600, color: 'inherit' }}>
        {CHECK_STATUS_LABEL[status]}
      </Typography>
    </Box>
  );
}

/** The status in the header of a panel: under the title on a phone, where a long name needs the width. */
export function PanelStatus({ children }: { children: React.ReactNode }) {
  return <Box sx={{ order: { xs: 1, sm: 0 }, flexBasis: { xs: '100%', sm: 'auto' }, flexShrink: 0 }}>{children}</Box>;
}

/** A label over a value in a panel ("Question it answers"). */
export function PanelField({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <Box>
      <Typography variant="caption" component="p" color="text.secondary" sx={{ mb: 0.5 }}>
        {label}
      </Typography>
      {children}
    </Box>
  );
}

/** `dataset.column` that wraps after its dot before it breaks inside a name. */
export function breakAtDots(text: string): React.ReactNode {
  return text.split(/(?<=\.)/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

/** Code shown as text (an expression, a key): monospace, wraps, never scrolls the page sideways. */
export function CodeText({ children, block = false }: { children: React.ReactNode; block?: boolean }) {
  return (
    <Typography
      component={block ? 'pre' : 'code'}
      variant="body2"
      sx={{
        fontFamily: 'monospace',
        overflowWrap: 'anywhere',
        whiteSpace: block ? 'pre-wrap' : undefined,
        m: 0,
        ...(block ? { bgcolor: 'action.hover', border: 1, borderColor: 'divider', borderRadius: 1, px: 1.5, py: 1 } : {}),
      }}
    >
      {children}
    </Typography>
  );
}

/**
 * SMS.7: "Reopen" for an accepted or rejected element. It sends
 * `reviewStatus: 'needs_review'`; a rejected element goes back into the
 * document. Nothing for an element still waiting for review. The caller
 * shows it to writers only.
 */
export function ReopenButton({
  reviewStatus,
  onClick,
  disabled = false,
  'aria-describedby': describedBy,
}: {
  reviewStatus: ReviewStatus;
  onClick: () => void;
  disabled?: boolean;
  /** The id of the text that says why it is disabled. */
  'aria-describedby'?: string;
}) {
  if (reviewStatus === 'needs_review') return null;
  return (
    <Button variant="outlined" startIcon={<ReopenIcon aria-hidden />} onClick={onClick} disabled={disabled} aria-describedby={describedBy} sx={{ minHeight: 44 }}>
      Reopen
    </Button>
  );
}

/** The toast after a decision: "x accepted", "x rejected and kept as a proposal", "x reopened for review". */
export function decisionMessage(name: string, status: ReviewStatus): string {
  return status === 'accepted' ? `${name} accepted` : status === 'rejected' ? `${name} rejected and kept as a proposal` : `${name} reopened for review`;
}
