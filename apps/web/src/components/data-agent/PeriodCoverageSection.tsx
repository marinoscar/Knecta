import { Box, Typography } from '@mui/material';
import { StatusChip } from '../../ui';
import type { PeriodCoverage } from '../../types';

/** Each overlap as a StatusChip status (tone and icon) and words. */
const OVERLAP_CHIP: Record<PeriodCoverage['overlap'], { status: string; label: string }> = {
  full: { status: 'completed', label: 'Covered' },
  partial: { status: 'partial', label: 'Partly covered' },
  none: { status: 'partial', label: 'No data' },
  inconclusive: { status: 'inconclusive', label: 'Could not check' },
};

/** "2026-07-01 to 2026-09-30", "from 2026-07-01", "up to 2026-09-30"; "not known" without an end. */
function datesText(from: string | null, to: string | null): string {
  if (from && to) return from === to ? from : `${from} to ${to}`;
  if (from) return `from ${from}`;
  return to ? `up to ${to}` : 'not known';
}

export interface PeriodCoverageSectionProps {
  coverage: PeriodCoverage;
}

/** The period each query asked for and the dates the data covers (#855). */
export function PeriodCoverageSection({ coverage }: PeriodCoverageSectionProps) {
  return (
    <Box sx={{ p: 2 }} data-testid="period-coverage-section">
      <Typography variant="subtitle2" component="h4" fontWeight={600} mb={1}>
        Period
      </Typography>
      {coverage.filters.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          The dates in the query could not be read, so the period was not checked.
        </Typography>
      )}
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        {coverage.filters.map((f, i) => {
          const chip = OVERLAP_CHIP[f.overlap] ?? { status: f.overlap, label: f.overlap };
          return (
            <Box
              component="li"
              key={`${f.dataset}-${f.field}-${i}`}
              data-testid="period-coverage-item"
              sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1 }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
                  {`Requested ${datesText(f.requested.from, f.requested.to)}, data covers ${datesText(f.covered.min, f.covered.max)}`}
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-word' }}>
                  {`${f.dataset}.${f.field}${f.readOn ? ` · dates read on ${f.readOn}` : ''}`}
                </Typography>
              </Box>
              <StatusChip status={chip.status} label={chip.label} />
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
