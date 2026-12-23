import { Box, Button } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { doctorPath } from './treatmentLinks';
import { pillSx } from './pillStyle';

export const DOCTOR_VIEWS = ['diagnosis', 'history', 'schedule', 'export'] as const;
export type DoctorView = (typeof DOCTOR_VIEWS)[number];

const LABEL: Record<DoctorView, string> = { diagnosis: 'Diagnosis', history: 'History', schedule: 'Schedule', export: 'Export' };

/** `?view=` of the Doctor tab; the diagnosis when absent or unknown. */
export function parseDoctorView(value: string | null): DoctorView {
  return (DOCTOR_VIEWS as readonly string[]).includes(value ?? '') ? (value as DoctorView) : 'diagnosis';
}

export interface DoctorSectionBarProps {
  ontologyId: string;
  view: DoctorView;
  /** The past check-up on screen, when it is not the latest. */
  pastRunId?: string | null;
}

/** The sections of the Doctor tab, each with its own address. */
export function DoctorSectionBar({ ontologyId, view, pastRunId = null }: DoctorSectionBarProps) {
  // Export takes the check-up on screen, and leads back to it. Any other section is about all of them or the latest.
  const runOf = (v: DoctorView) => (v === 'export' || (v === 'diagnosis' && view === 'export') ? pastRunId : null);
  return (
    <Box component="nav" aria-label="Doctor sections" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {DOCTOR_VIEWS.map((v) => (
        <Button
          key={v}
          component={RouterLink}
          to={doctorPath(ontologyId, { view: v === 'diagnosis' ? null : v, run: runOf(v) })}
          replace
          variant={v === view ? 'contained' : 'outlined'}
          disableElevation
          aria-current={v === view ? 'page' : undefined}
          sx={pillSx(v === view)}
        >
          {LABEL[v]}
        </Button>
      ))}
    </Box>
  );
}
