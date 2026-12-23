/** Step 2: the name of the model and its generation context. #643 redesigns it. */
import { Box, Button, Paper, TextField } from '@mui/material';
import { ArrowBack as BackIcon, ArrowForward as NextIcon } from '@mui/icons-material';

export interface NameContextStepProps {
  modelName: string;
  onModelName: (value: string) => void;
  modelInstructions: string;
  onModelInstructions: (value: string) => void;
  canContinue: boolean;
  onBack: () => void;
  onNext: () => void;
}

export function NameContextStep({ modelName, onModelName, modelInstructions, onModelInstructions, canContinue, onBack, onNext }: NameContextStepProps) {
  return (
    <>
      <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
        <TextField
          fullWidth
          required
          label="Model Name"
          value={modelName}
          onChange={(e) => onModelName(e.target.value)}
          placeholder="e.g., Sales Analytics, HR Database Model"
          helperText="Give your semantic model a descriptive name"
          inputProps={{ maxLength: 255 }}
          sx={{ mb: 2 }}
        />
        <TextField
          fullWidth
          multiline
          minRows={3}
          maxRows={6}
          label="Generation context (optional)"
          value={modelInstructions}
          onChange={(e) => onModelInstructions(e.target.value)}
          placeholder="Business domain, audience, glossary, naming conventions, what to ignore"
          helperText="Saved as the model's generation context: every AI run and suggestion on this model reads it. You can read and edit it later with the model's Context button."
        />
      </Paper>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, mt: 3 }}>
        <Button startIcon={<BackIcon />} onClick={onBack} sx={{ minHeight: 44 }}>
          Back to tables
        </Button>
        <Button variant="contained" endIcon={<NextIcon />} disabled={!canContinue || modelName.trim().length === 0} onClick={onNext} sx={{ minHeight: 44 }}>
          Next: generate
        </Button>
      </Box>
    </>
  );
}
