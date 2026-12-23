/**
 * One finding on its own (`?finding=<id>`): the card with the other options
 * for its treatment. `remap_field` leads here until the remap dialog exists.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, Card, Typography } from '@mui/material';
import { ArrowBack as BackIcon, SearchOff as MissingIcon } from '@mui/icons-material';
import { Link as RouterLink } from 'react-router-dom';
import { ApiError } from '../../../services/api';
import { getDoctorFinding, type DoctorFindingDetailResponse } from '../../../services/ontologyDoctor';
import { CardSkeleton, EmptyState, ErrorBanner } from '../../../ui';
import { DoctorFindingCard } from './DoctorFindingCard';
import { DoctorTreatmentButton, type DoctorTreatmentHandlers } from './DoctorTreatmentButton';
import { treatmentText } from './findingText';

export interface DoctorFindingViewProps extends DoctorTreatmentHandlers {
  ontologyId: string;
  runId: string;
  findingId: string;
  backTo: string;
}

export function DoctorFindingView({ ontologyId, runId, findingId, backTo, ...handlers }: DoctorFindingViewProps) {
  const [finding, setFinding] = useState<DoctorFindingDetailResponse | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setFinding(null);
    setMissing(false);
    setError(null);
    try {
      const result = await getDoctorFinding(ontologyId, runId, findingId);
      if (id === request.current) setFinding(result);
    } catch (err) {
      if (id !== request.current) return;
      if (err instanceof ApiError && err.status === 404) setMissing(true);
      else setError(err instanceof Error ? err.message : 'Failed to load the finding');
    }
  }, [ontologyId, runId, findingId]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  const own = { ...handlers, context: { ...handlers.context, onFindingPage: true } };
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Box>
        <Button component={RouterLink} to={backTo} startIcon={<BackIcon />} sx={{ minHeight: 44 }}>
          Back to the diagnosis
        </Button>
      </Box>
      <ErrorBanner error={error} onRetry={() => void load()} />
      {missing && <EmptyState Icon={MissingIcon} title="This finding is not in the latest check-up" body="It may have been treated since, or the check-up was run again." />}
      {!finding && !missing && !error && <CardSkeleton rows={1} />}
      {finding && <DoctorFindingCard finding={finding} {...own} />}
      {finding && finding.treatment.alternatives.length > 0 && (
        <Card variant="outlined" component="section" aria-labelledby="doctor-other-options" sx={{ p: { xs: 2, sm: 2.5 } }}>
          <Typography id="doctor-other-options" variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
            Other options
          </Typography>
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {finding.treatment.alternatives.map((option, i) => (
              <Box
                component="li"
                key={i}
                sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { sm: 'center' }, justifyContent: 'space-between', gap: 1.5, py: 1.5, borderTop: i > 0 ? 1 : 0, borderColor: 'divider' }}
              >
                <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  {treatmentText(option, finding)}
                </Typography>
                <Box sx={{ flexShrink: 0 }}>
                  <DoctorTreatmentButton option={option} finding={finding} {...own} />
                </Box>
              </Box>
            ))}
          </Box>
        </Card>
      )}
    </Box>
  );
}
