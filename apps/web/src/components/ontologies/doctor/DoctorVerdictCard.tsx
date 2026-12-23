import { Box, Button, Card, Link, Tooltip, Typography } from '@mui/material';
import {
  CheckCircleOutlined as HealthyIcon,
  ErrorOutline as AttentionIcon,
  WarningAmber as TreatmentIcon,
} from '@mui/icons-material';
import { Link as RouterLink } from 'react-router-dom';
import type { DoctorRunSummary, DoctorTier, DoctorVerdict } from '../../../services/ontologyDoctor';
import { useConfirm } from '../../../ui';
import { FULL_EXAMINATION_AVAILABLE } from './doctorFeatures';
import { formatDuration, formatWhen } from './doctorTime';
import { verdictText } from './findingText';

const VERDICT: Record<DoctorVerdict, { label: string; color: string; Icon: typeof HealthyIcon }> = {
  healthy: { label: 'Healthy', color: 'success.main', Icon: HealthyIcon },
  needs_attention: { label: 'Needs attention', color: 'warning.main', Icon: AttentionIcon },
  needs_treatment: { label: 'Needs treatment', color: 'error.main', Icon: TreatmentIcon },
};

function startedText(run: DoctorRunSummary): string {
  if (run.trigger === 'schedule') return 'scheduled';
  const by = run.startedBy ? ` by ${run.startedBy.name}` : '';
  if (run.trigger === 'model_change') return `after a change to the semantic model${by}`;
  if (run.trigger === 'rebuild') return `after a rebuild${by}`;
  return run.startedBy ? `started by ${run.startedBy.name}` : 'started by hand';
}

/** "Last check-up today at 06:12 (scheduled, quick check-up, 41 seconds)." */
export function lastCheckupText(run: DoctorRunSummary, now: Date = new Date(), subject = 'Last check-up'): string {
  const details = [
    startedText(run),
    run.tier === 'full' ? 'full examination' : 'quick check-up',
    ...(run.durationMs !== null ? [formatDuration(run.durationMs)] : []),
  ];
  return `${subject} ${formatWhen(run.finishedAt ?? run.createdAt, now)} (${details.join(', ')}).`;
}

export interface DoctorRunButtonsProps {
  onRun: (tier: DoctorTier) => void;
  /** A check-up is running or being started. */
  disabled: boolean;
}

/** Run check-up and Full examination, stacked. */
export function DoctorRunButtons({ onRun, disabled }: DoctorRunButtonsProps) {
  const confirm = useConfirm();
  const runFull = async () => {
    const ok = await confirm({
      title: 'Run a full examination?',
      body: 'Runs read-only queries on your warehouse and uses its compute.',
      confirmLabel: 'Run examination',
    });
    if (ok) onRun('full');
  };
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Button variant="contained" onClick={() => onRun('quick')} disabled={disabled} sx={{ minHeight: 44 }}>
        Run check-up
      </Button>
      <Tooltip title={FULL_EXAMINATION_AVAILABLE ? '' : 'Not available yet. It will also test joins, metrics and verified queries on the warehouse.'}>
        {/* A disabled button fires no events: the wrapper carries the tooltip. */}
        <Box component="span" sx={{ display: 'flex' }}>
          <Button variant="outlined" fullWidth onClick={() => void runFull()} disabled={disabled || !FULL_EXAMINATION_AVAILABLE} sx={{ minHeight: 44 }}>
            Full examination
          </Button>
        </Box>
      </Tooltip>
    </Box>
  );
}

export interface DoctorVerdictCardProps {
  run: DoctorRunSummary;
  /** `ontologies:write` and the Doctor is on: show the run buttons. */
  canRun: boolean;
  running: boolean;
  onRun: (tier: DoctorTier) => void;
  nextRunAt?: string | null;
  /** The Schedule section, linked from the next check-up. */
  scheduleTo?: string;
  /** An older check-up than the latest. */
  past?: boolean;
}

/** The verdict of a completed check-up, the latest one by default, in business terms. */
export function DoctorVerdictCard({ run, canRun, running, onRun, nextRunAt, scheduleTo, past = false }: DoctorVerdictCardProps) {
  const verdict = VERDICT[run.verdict ?? 'needs_attention'];
  const text = verdictText(run);
  return (
    <Card
      variant="outlined"
      component="section"
      aria-label="Verdict"
      sx={{ p: { xs: 2, sm: 3 }, display: 'grid', gap: 3, alignItems: 'center', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: canRun ? 'minmax(0, 1fr) 260px' : 'minmax(0, 1fr)' } }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: verdict.color }}>
          <verdict.Icon aria-hidden fontSize="small" />
          <Typography variant="overline" component="p" sx={{ fontWeight: 600, lineHeight: 1.5 }}>
            {verdict.label}
          </Typography>
        </Box>
        <Typography variant="h5" component="h2" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
          {text.title}
        </Typography>
        <Typography color="text.secondary" sx={{ mt: 1, maxWidth: '80ch' }}>
          {text.sentence} {lastCheckupText(run, new Date(), past ? 'This check-up ran' : undefined)}
        </Typography>
        {nextRunAt && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {scheduleTo ? (
              <Link component={RouterLink} to={scheduleTo} replace sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
                Next check-up {formatWhen(nextRunAt)}
              </Link>
            ) : (
              `Next check-up ${formatWhen(nextRunAt)}.`
            )}
          </Typography>
        )}
      </Box>
      {canRun && <DoctorRunButtons onRun={onRun} disabled={running} />}
    </Card>
  );
}
