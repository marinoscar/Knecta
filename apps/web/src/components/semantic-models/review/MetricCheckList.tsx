/**
 * The checks of a metric by name, each with its outcome and a sentence: the
 * metric panel (what is stored) and the metric editor (the draft) show the
 * same list.
 */
import { Box, Typography } from '@mui/material';
import type { ModelElement } from '../../../services/semanticModelElements';
import { metricCheckDetail, type MetricCheck } from './metricEvidence';
import { CheckOutcome } from './ReviewParts';

export interface MetricCheckListProps {
  checks: MetricCheck[];
  evidence: ModelElement['evidence'];
  /** Also says what a passed check looked at (the editor). */
  explainPassed?: boolean;
  /** The reason code of the whole check, when the API gave one (a dry run left out for a query dataset). */
  reasonCode?: string | null;
}

export function MetricCheckList({ checks, evidence, explainPassed = false, reasonCode = null }: MetricCheckListProps) {
  return (
    <Box component="ul" aria-label="Checks" sx={{ listStyle: 'none', p: 0, m: 0, display: 'flex', flexDirection: 'column', gap: explainPassed ? 1.25 : 0.75 }}>
      {checks.map((c) => {
        const detail = explainPassed || c.status !== 'passed' ? metricCheckDetail(c, evidence, reasonCode) : null;
        return (
          <Box component="li" key={c.id} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1.5 }}>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: explainPassed ? 600 : undefined }}>
                {c.label}
              </Typography>
              {detail && (
                <Typography variant="caption" component="p" color="text.secondary" sx={{ lineHeight: 1.4, overflowWrap: 'anywhere' }}>
                  {detail}
                </Typography>
              )}
            </Box>
            <CheckOutcome status={c.status} />
          </Box>
        );
      })}
    </Box>
  );
}
