import { useId, useState } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { ExpandLess as CloseIcon, ExpandMore as OpenIcon } from '@mui/icons-material';
import { useDoctorFindings } from '../../../hooks/useDoctorFindings';
import type { DoctorSeverity } from '../../../services/ontologyDoctor';
import { CardSkeleton, ErrorBanner } from '../../../ui';
import { DoctorFindingList } from './DoctorFindingList';
import type { DoctorTreatmentHandlers } from './DoctorTreatmentButton';
import { num } from './findingText';

export interface DoctorAcknowledgedGroupProps extends DoctorTreatmentHandlers {
  runId: string;
  severity: DoctorSeverity | null;
  count: number;
}

/** The acknowledged findings of the latest check-up, closed at first and read when opened. */
export function DoctorAcknowledgedGroup({ runId, severity, count, ...handlers }: DoctorAcknowledgedGroupProps) {
  const [open, setOpen] = useState(false);
  const contentId = useId();
  const findings = useDoctorFindings(handlers.context.ontologyId, open ? runId : null, severity, true);
  return (
    <Box component="section" aria-label="Acknowledged" sx={{ mt: 2.5, pt: 1.5, borderTop: 1, borderColor: 'divider' }}>
      <Typography component="h3" sx={{ m: 0 }}>
        <Button
          color="inherit"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={open ? contentId : undefined}
          startIcon={open ? <CloseIcon /> : <OpenIcon />}
          sx={{ minHeight: 44, ml: -1, fontWeight: 600 }}
        >
          Acknowledged · {num(count)}
        </Button>
      </Typography>
      <Typography variant="body2" color="text.secondary">
        Known and waiting. They do not count in the verdict until their date.
      </Typography>
      {open && (
        <Box id={contentId} sx={{ mt: 2 }}>
          <ErrorBanner error={findings.error} onRetry={findings.retry} />
          {findings.shown === null && !findings.error && <CardSkeleton rows={1} />}
          {findings.items.length > 0 && (
            <DoctorFindingList
              findings={findings.items}
              groups={findings.groups}
              total={findings.total}
              loadingMore={findings.loading}
              onShowMore={findings.loadMore}
              {...handlers}
            />
          )}
        </Box>
      )}
    </Box>
  );
}
