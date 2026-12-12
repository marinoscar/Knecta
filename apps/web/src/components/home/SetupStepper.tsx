import {
  Card,
  CardContent,
  Typography,
  Stepper,
  Step,
  StepLabel,
  Button,
  useTheme,
  useMediaQuery,
} from '@mui/material';
import { useNavigate } from 'react-router-dom';

interface SetupStepperProps {
  connectionsTotal: number;
  readyModelsCount: number;
  readyOntologiesCount: number;
  chatsTotal: number;
}

export function SetupStepper({
  connectionsTotal,
  readyModelsCount,
  readyOntologiesCount,
  chatsTotal,
}: SetupStepperProps) {
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'));
  const navigate = useNavigate();

  const steps = [
    {
      label: 'Connect a database',
      completed: connectionsTotal > 0,
      path: '/connections',
    },
    {
      label: 'Generate a semantic model',
      completed: readyModelsCount > 0,
      path: '/semantic-models/new',
    },
    {
      label: 'Create an ontology',
      completed: readyOntologiesCount > 0,
      path: '/ontologies',
    },
    {
      label: 'Ask a question',
      completed: chatsTotal > 0,
      path: '/agent',
    },
  ];

  const allComplete = steps.every((s) => s.completed);
  if (allComplete) return null;

  const activeStep = steps.findIndex((s) => !s.completed);

  return (
    <Card variant="outlined" component="section" aria-label="Set up Knecta">
      <CardContent sx={{ p: { xs: 2, sm: 3 }, '&:last-child': { pb: { xs: 2, sm: 3 } } }}>
        <Typography variant="h6" component="h2" sx={{ mb: 2 }}>
          Set up Knecta
        </Typography>
        <Stepper
          activeStep={activeStep}
          alternativeLabel={isDesktop}
          orientation={isDesktop ? 'horizontal' : 'vertical'}
        >
          {steps.map((step, index) => (
            <Step key={step.label} completed={step.completed} active={index === activeStep}>
              <StepLabel>
                {step.label}
                {index === activeStep && (
                  <Button
                    variant="text"
                    size="small"
                    color="primary"
                    onClick={() => navigate(step.path)}
                    sx={{ display: 'block', mt: 0.5 }}
                  >
                    {step.label}
                  </Button>
                )}
              </StepLabel>
            </Step>
          ))}
        </Stepper>
      </CardContent>
    </Card>
  );
}
