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

/** The sections of the Doctor tab, each with its own address. */
export function DoctorSectionBar({ ontologyId, view }: { ontologyId: string; view: DoctorView }) {
  return (
    <Box component="nav" aria-label="Doctor sections" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {DOCTOR_VIEWS.map((v) => (
        <Button
          key={v}
          component={RouterLink}
          to={doctorPath(ontologyId, { view: v === 'diagnosis' ? null : v })}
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
