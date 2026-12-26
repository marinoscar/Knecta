import { Box, Chip, Stack, Typography } from '@mui/material';
import { FactCheckOutlined as CauseIcon, Inventory2Outlined as KeptIcon } from '@mui/icons-material';
import type { AnswerReview } from '../../types';
import { REVIEW_OUTCOMES, causeLabel } from './answerReviewModel';
import { RelativeTime } from '../../ui';

/** A saved review on its queue item: the cause, what was expected, kept traces, who and when. */
export function AnswerReviewSummary({ review }: { review: AnswerReview }) {
  const outcome = REVIEW_OUTCOMES.find((o) => o.value === review.expectedOutcome);
  const expected = [
    outcome && `Expected: ${outcome.label.charAt(0).toLowerCase()}${outcome.label.slice(1)}`,
    review.expectedDatasets.length > 0 && `Expected data: ${review.expectedDatasets.join(', ')}`,
    review.expectedConcepts.length > 0 && `Expected concepts: ${review.expectedConcepts.join(', ')}`,
    review.correctedSql && 'Corrected SQL recorded',
  ].filter((line): line is string => Boolean(line));
  const by = review.updatedBy?.displayName;
  return (
    <Box role="group" aria-label="Recorded review" sx={{ mt: 1, p: 1, border: 1, borderColor: 'divider', borderRadius: 1, minWidth: 0 }}>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75 }}>
        <Chip size="small" variant="outlined" color="primary" icon={<CauseIcon aria-hidden />} label={causeLabel(review.rootCause)} />
        {review.keepTraces && <Chip size="small" variant="outlined" icon={<KeptIcon aria-hidden />} label="Traces kept" />}
      </Stack>
      {expected.map((line, i) => (
        <Typography key={line} variant="caption" component="p" sx={{ mt: i === 0 ? 0.5 : 0, overflowWrap: 'anywhere' }}>
          {line}
        </Typography>
      ))}
      <Typography variant="caption" component="p" color="text.secondary" sx={{ mt: 0.25 }}>
        <RelativeTime value={review.updatedAt} prefix="Reviewed" />
        {by ? ` by ${by}` : ''}
      </Typography>
    </Box>
  );
}
