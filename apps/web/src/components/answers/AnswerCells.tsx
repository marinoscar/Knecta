// The parts of one answer in a list (ANS.5, #976), the same in the table and
// on a phone card.
import ThumbDownOutlinedIcon from '@mui/icons-material/ThumbDownOutlined';
import ThumbUpOutlinedIcon from '@mui/icons-material/ThumbUpOutlined';
import { Box, Chip, Tooltip, Typography } from '@mui/material';

import type { AnswerSummary } from '../../types/answers';
import { StatusChip } from '../../ui';
import { OUTCOME_LABELS } from '../diagnostics/signals';
import { NOT_RECORDED, OUTCOME_STATUS, otherModels, RATING_LABELS, REASON_LABELS } from './format';

/** Shown where a value cannot exist for this answer; named for assistive technology. */
function Dash({ label }: { label: string }) {
  return (
    <Typography variant="body2" color="text.secondary" component="span" role="img" aria-label={label}>
      —
    </Typography>
  );
}

export function OutcomeChip({ outcome }: { outcome: AnswerSummary['outcome'] }) {
  const label = OUTCOME_LABELS[outcome];
  return label ? <StatusChip status={OUTCOME_STATUS[outcome]} label={label} /> : <StatusChip status={outcome} />;
}

/** Icon and word; under a "Not right", the reason and whether a review was asked for. */
export function Rating({ row }: { row: Pick<AnswerSummary, 'rating' | 'reason' | 'reviewRequested'> }) {
  if (!row.rating) return <Dash label="Not rated" />;
  const Icon = row.rating === 'up' ? ThumbUpOutlinedIcon : ThumbDownOutlinedIcon;
  const details = row.rating === 'down' ? [row.reason ? (REASON_LABELS[row.reason] ?? row.reason) : null, row.reviewRequested ? 'review asked' : null].filter(Boolean) : [];
  return (
    <Box component="span" sx={{ display: 'inline-block', whiteSpace: 'normal' }}>
      <Typography variant="body2" component="span" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, whiteSpace: 'nowrap' }}>
        <Icon aria-hidden sx={{ fontSize: 18, color: row.rating === 'up' ? 'primary.main' : 'secondary.main' }} />
        {RATING_LABELS[row.rating]}
      </Typography>
      {details.length > 0 && (
        <Typography variant="caption" color="text.secondary" component="span" sx={{ display: 'block' }}>
          {details.join(' · ')}
        </Typography>
      )}
    </Box>
  );
}

/** Only an answer can be verified: any other outcome shows a dash. */
export function VerifiedState({ row, pending = 'Not yet' }: { row: Pick<AnswerSummary, 'outcome' | 'verified'>; pending?: string }) {
  if (row.outcome !== 'answer') return <Dash label="Cannot be verified" />;
  return row.verified ? <Chip size="small" variant="outlined" color="success" label="Verified" /> : <Chip size="small" variant="outlined" label={pending} sx={{ color: 'text.secondary' }} />;
}

/** The main model, and "+N" for the others the answer used. */
export function ModelName({ row }: { row: Pick<AnswerSummary, 'model' | 'models'> }) {
  if (!row.model) return <>{NOT_RECORDED}</>;
  const others = otherModels(row);
  return (
    <>
      {row.model}
      {others.length > 0 && (
        <Tooltip title={row.models.join(', ')}>
          <Box component="span" tabIndex={0} aria-label={`and ${others.length} more: ${others.join(', ')}`} role="note" sx={{ ml: 0.75, color: 'text.secondary', cursor: 'default' }}>
            +{others.length}
          </Box>
        </Tooltip>
      )}
    </>
  );
}
