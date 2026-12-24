import { Box, Card, Typography } from '@mui/material';
import type { DoctorFinding } from '../../../services/ontologyDoctor';
import { DoctorTreatmentButton, type DoctorTreatmentHandlers } from './DoctorTreatmentButton';
import { treatmentText } from './findingText';
import { afterOptionsText, treatmentSteps } from './treatmentSteps';
import { useFindingConnection } from './useFindingConnection';

/** "Recommended treatment" as numbered steps, with the other options under them. */
export function DoctorTreatmentPlan({ finding, ...handlers }: DoctorTreatmentHandlers & { finding: DoctorFinding }) {
  const steps = treatmentSteps(finding, useFindingConnection(finding, handlers.context)?.name);
  const { alternatives } = finding.treatment;
  const after = afterOptionsText(finding);
  return (
    <Card variant="outlined" component="section" aria-labelledby="doctor-treatment" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Typography id="doctor-treatment" variant="overline" component="h3" sx={{ display: 'block', color: 'secondary.main', fontWeight: 600, lineHeight: 1.5 }}>
        Recommended treatment
      </Typography>
      {finding.treatment.action === 'remap_field' && (
        <Typography variant="h6" component="p">
          Treat it as a rename
        </Typography>
      )}
      {steps.length === 0 && (
        <Typography variant="body2" sx={{ mt: 1 }}>
          {treatmentText(finding.treatment, finding)}
        </Typography>
      )}
      {steps.length > 0 && (
        <Box component="ol" sx={{ listStyle: 'none', m: 0, mt: 1.5, p: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          {steps.map((step, i) => (
            <Box component="li" key={step.id} data-step={step.id} sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.default', '& > .MuiButton-root': { mt: 1.5 } }}>
              <Typography variant="subtitle2" component="h4" sx={{ overflowWrap: 'anywhere' }}>
                {steps.length > 1 && `${i + 1} · `}
                {step.title}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                {step.body}
              </Typography>
              <DoctorTreatmentButton option={step.option} finding={finding} primary={i === 0} {...handlers} />
            </Box>
          ))}
        </Box>
      )}
      {alternatives.length > 0 && (
        <Box component="section" aria-labelledby="doctor-other-options" sx={{ mt: 2, pt: 2, borderTop: 1, borderColor: 'divider' }}>
          <Typography id="doctor-other-options" variant="subtitle2" component="h4" color="text.secondary">
            Other options
          </Typography>
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {alternatives.map((option, i) => (
              <Box component="li" key={i} sx={{ py: 1.5, borderTop: i > 0 ? 1 : 0, borderColor: 'divider', '& > .MuiButton-root': { mt: 1 } }}>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  {treatmentText(option, finding)}
                </Typography>
                <DoctorTreatmentButton option={option} finding={finding} {...handlers} />
              </Box>
            ))}
          </Box>
          {after && (
            <Typography variant="body2" color="text.secondary">
              {after}
            </Typography>
          )}
        </Box>
      )}
    </Card>
  );
}
