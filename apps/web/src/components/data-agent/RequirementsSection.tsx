import { Box, Typography } from '@mui/material';
import { StatusChip } from '../../ui';
import type { RequirementKind, RequirementOutcome, RequirementsCheck } from '../../types';

/** Each outcome as a StatusChip status (tone and icon) and words. Inconclusive and not checked stay neutral. */
const OUTCOME_CHIP: Record<RequirementOutcome, { status: string; label: string }> = {
  met: { status: 'completed', label: 'Met' },
  unmet: { status: 'partial', label: 'Unmet' },
  inconclusive: { status: 'inconclusive', label: 'Inconclusive' },
  not_checked: { status: 'not_checked', label: 'Not checked' },
};

const KIND_LABEL: Record<RequirementKind, string> = {
  filter_value: 'Filter value',
  year: 'Year',
  date_range: 'Date range',
  relative_window: 'Relative window',
  top_n: 'Top N',
  order: 'Order',
  distinct: 'Distinct',
  ratio: 'Ratio',
  scale: 'Scale',
  quantifier: 'Quantifier',
  output: 'Output',
};

export interface RequirementsSectionProps {
  requirements: RequirementsCheck;
}

/** The question's explicit requirements and whether the SQL met each (DA3.3). */
export function RequirementsSection({ requirements }: RequirementsSectionProps) {
  const { checked, dropped, sentBack } = requirements;
  return (
    <Box sx={{ p: 2 }} data-testid="requirements-section">
      <Typography variant="subtitle2" component="h4" fontWeight={600} mb={1}>
        Requirements
      </Typography>
      {checked.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No explicit requirements found in the question.
        </Typography>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          {checked.map((req, i) => {
            const chip = OUTCOME_CHIP[req.outcome] ?? { status: req.outcome, label: req.outcome };
            return (
              <Box
                component="li"
                key={`${req.kind}-${i}`}
                data-testid="requirement-item"
                sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1 }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
                    {req.phrase}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {KIND_LABEL[req.kind] ?? req.kind}
                    {req.value ? ` · ${req.value}` : ''}
                  </Typography>
                </Box>
                <StatusChip status={chip.status} label={chip.label} />
              </Box>
            );
          })}
        </Box>
      )}
      {sentBack && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          Sent back once to fix a missed requirement
        </Typography>
      )}
      {dropped > 0 && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
          {dropped} dropped (not stated in the question)
        </Typography>
      )}
    </Box>
  );
}
