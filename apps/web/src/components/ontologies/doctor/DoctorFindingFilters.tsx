import { Box, Button } from '@mui/material';
import { DOCTOR_SEVERITIES, type DoctorCounts, type DoctorSeverity } from '../../../services/ontologyDoctor';
import { statusLabel } from '../../../ui';
import { num } from './findingText';
import { pillSx } from './pillStyle';

/** `?severity=` of the Doctor tab; null shows every finding. */
export function parseSeverity(value: string | null): DoctorSeverity | null {
  return (DOCTOR_SEVERITIES as readonly string[]).includes(value ?? '') ? (value as DoctorSeverity) : null;
}

export interface DoctorFindingFiltersProps {
  counts: DoctorCounts;
  value: DoctorSeverity | null;
  onChange: (value: DoctorSeverity | null) => void;
}

/** All, Breaking, Degraded, Inconclusive, Info, each with its count. */
export function DoctorFindingFilters({ counts, value, onChange }: DoctorFindingFiltersProps) {
  const total = DOCTOR_SEVERITIES.reduce((sum, s) => sum + counts[s], 0);
  const options: { value: DoctorSeverity | null; label: string; count: number }[] = [
    { value: null, label: 'All', count: total },
    ...DOCTOR_SEVERITIES.map((s) => ({ value: s, label: statusLabel(s), count: counts[s] })),
  ];
  return (
    <Box role="group" aria-label="Filter findings by severity" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {options.map((o) => (
        <Button
          key={o.label}
          variant={o.value === value ? 'contained' : 'outlined'}
          disableElevation
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          sx={pillSx(o.value === value)}
        >
          {o.label} · {num(o.count)}
        </Button>
      ))}
    </Box>
  );
}
