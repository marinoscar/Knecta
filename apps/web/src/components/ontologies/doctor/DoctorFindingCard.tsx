import { Box, Button, Card, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { DoctorFinding } from '../../../services/ontologyDoctor';
import { StatusChip } from '../../../ui';
import { DoctorConnectionLine } from './DoctorConnectionLine';
import { DoctorFindingMarks } from './DoctorFindingMarks';
import { DoctorTreatmentButton, type DoctorTreatmentHandlers } from './DoctorTreatmentButton';
import { formatDayMonth, useDisplayTimeZone } from '../../../ui';
import { doctorPath } from './treatmentLinks';
import { useFindingConnection } from './useFindingConnection';
import { LAYER_LABEL, affectsText, findingText, joinNames, plural, treatmentText } from './findingText';

export interface DoctorFindingCardProps extends DoctorTreatmentHandlers {
  finding: DoctorFinding;
  /** The concept whose group shows the card; its other concepts are named on it. */
  groupConcept?: string | null;
}

/** One finding: what happened, what it affects, and the recommended treatment with one action. */
export function DoctorFindingCard({ finding, groupConcept = null, ...handlers }: DoctorFindingCardProps) {
  const timeZone = useDisplayTimeZone();
  const { title, sentence } = findingText(finding);
  const connection = useFindingConnection(finding, handlers.context);
  const others = finding.concepts.filter((c) => c !== groupConcept);
  return (
    <Card
      variant="outlined"
      component="article"
      aria-label={title}
      data-severity={finding.severity}
      sx={{ p: { xs: 2, sm: 2.5 }, display: 'grid', gap: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) minmax(280px, 30%)' } }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <StatusChip status={finding.severity} />
          <DoctorFindingMarks finding={finding} />
          <Typography variant="body2" color="text.secondary">
            {LAYER_LABEL[finding.layer]}
          </Typography>
        </Box>
        <Typography variant="subtitle1" component="h4" sx={{ mt: 1, fontWeight: 600, overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        <DoctorConnectionLine connection={connection} />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, maxWidth: '80ch', overflowWrap: 'anywhere' }}>
          {sentence}
          {finding.carriedFromCheckedAt ? ` Found by the full examination on ${formatDayMonth(finding.carriedFromCheckedAt, undefined, { timeZone })}.` : ''}
        </Typography>
        <Typography variant="body2" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
          <Box component="span" sx={{ color: 'text.secondary' }}>
            Affects:{' '}
          </Box>
          {affectsText(finding)}
        </Typography>
        {others.length > 0 && groupConcept !== null && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
            Also touches {joinNames(others)}.
          </Typography>
        )}
        {finding.foldedCount > 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            Explains {plural(finding.foldedCount, 'other finding')}, not listed here.
          </Typography>
        )}
        {/* The button of a remap already leads to this page. */}
        {finding.treatment.action !== 'remap_field' && (
          <Button
            component={RouterLink}
            to={doctorPath(handlers.context.ontologyId, { severity: handlers.context.severity, run: handlers.context.runId, finding: finding.id })}
            aria-label={`See details: ${title}`}
            sx={{ mt: 0.5, ml: -1, minHeight: 44 }}
          >
            See details
          </Button>
        )}
      </Box>
      <Box sx={{ p: 2, minWidth: 0, borderRadius: 1, border: 1, borderColor: 'divider', bgcolor: 'background.default', alignSelf: 'start' }}>
        <Typography variant="overline" component="p" sx={{ color: 'secondary.main', fontWeight: 600, lineHeight: 1.5 }}>
          Recommended treatment
        </Typography>
        <Typography variant="body2" sx={{ mt: 0.5, mb: 1.5, overflowWrap: 'anywhere' }}>
          {treatmentText(finding.treatment, finding)}
        </Typography>
        <DoctorTreatmentButton option={finding.treatment} finding={finding} {...handlers} />
      </Box>
    </Card>
  );
}
