/** The frame of a step of "New semantic model" (#1340): a panel, help beside it, and Back and Next below. */
import type { ReactNode } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Box, Button, Paper, Typography } from '@mui/material';
import { ExpandMore as ExpandIcon } from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';

/** The panel, and `help` (`SidePanel`s) next to it, or under it where there is no room. */
export function StepPanel({ label, help, children }: { label: string; help: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ display: 'grid', gap: 2, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 320px' } }}>
      <Paper variant="outlined" component="section" aria-label={label} sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {children}
      </Paper>
      <Box component="aside" aria-label="Help for this step" sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        {help}
      </Box>
    </Box>
  );
}

/** A card of help; on a phone it is closed. */
export function SidePanel({ title, children }: { title: string; children: ReactNode }) {
  const { isPhone } = useBreakpoint();
  if (isPhone) {
    return (
      <Accordion variant="outlined" disableGutters sx={{ borderRadius: 1, '&::before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<ExpandIcon />} sx={{ minHeight: 48 }}>
          <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>
            {title}
          </Typography>
        </AccordionSummary>
        <AccordionDetails>{children}</AccordionDetails>
      </Accordion>
    );
  }
  return (
    <Paper variant="outlined" component="section" sx={{ p: 2.5, minWidth: 0 }}>
      <Typography component="h2" variant="h6" sx={{ mb: 1 }}>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

/** A paragraph of a `SidePanel`; `term` starts it in bold. */
export function Hint({ term, children }: { term?: string; children: ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ '& + &': { mt: 1.25 } }}>
      {term && (
        <Box component="strong" sx={{ color: 'text.primary', fontWeight: 600 }}>
          {term}{' '}
        </Box>
      )}
      {children}
    </Typography>
  );
}

export interface StepButtonsProps {
  /** Without one the step is the first. */
  onBack?: () => void;
  onSkip?: () => void;
  next: string;
  onNext: () => void;
  /** Something is asked or saved: the words the button shows meanwhile. */
  busy?: string | null;
  disabled?: boolean;
  /** Id of what says why Next is off. */
  describedBy?: string;
}

/** On a phone they are as wide as the screen, the main one on top. */
export function StepButtons({ onBack, onSkip, next, onNext, busy = null, disabled, describedBy }: StepButtonsProps) {
  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, mt: 3, '& > .MuiButton-root': { minHeight: 44 } }}>
      {onBack && (
        <Button onClick={onBack} disabled={busy !== null}>
          Back
        </Button>
      )}
      {onSkip && (
        <Button onClick={onSkip} disabled={busy !== null}>
          Skip for now
        </Button>
      )}
      <Button variant="contained" onClick={onNext} disabled={disabled || busy !== null} aria-describedby={describedBy} sx={{ ml: { sm: 'auto' } }}>
        {busy ?? next}
      </Button>
    </Box>
  );
}

const CHECK_TIMEOUT_MS = 5000;

/** Next waits this long for a check; then the run's own checks answer. */
export const within = <T,>(answer: Promise<T>, otherwise: T): Promise<T> => Promise.race([answer, new Promise<T>((resolve) => setTimeout(() => resolve(otherwise), CHECK_TIMEOUT_MS))]);
