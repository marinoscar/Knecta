import { Box, Card, CardContent, FormControlLabel, Radio, RadioGroup, Typography } from '@mui/material';
import type { AvailableModel } from '../../types';
import { DefaultModelChip, groupByProvider, modelOfNewChat, readLastModelId } from '../ask';

interface DefaultModelSettingsProps {
  models: AvailableModel[];
  /** The saved choice; null while the person made none. */
  savedId: string | null;
  disabled?: boolean;
  /** Saves the choice. */
  onChange: (id: string) => void;
}

/** Settings > AI model (#1394): saved when it is chosen, like the theme. */
export function DefaultModelSettings({ models, savedId, disabled = false, onChange }: DefaultModelSettingsProps) {
  // Without a saved choice: what a new question starts with now
  const { model: current } = modelOfNewChat(models, { ownDefaultId: savedId, lastUsedId: readLastModelId() });
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="h6" component="h2" gutterBottom id="default-model">
          Your default model
        </Typography>
        <Typography variant="body2" color="text.secondary">
          You can still choose another one with the plus button.
        </Typography>
        <RadioGroup aria-labelledby="default-model" value={current?.id ?? ''}>
          {groupByProvider(models).map((group) => (
            <Box key={group.id} role="group" aria-label={group.name} sx={{ mt: 2 }}>
              <Typography variant="subtitle2" component="h3" color="text.secondary" sx={{ mb: 0.5, overflowWrap: 'anywhere' }}>
                {group.name}
              </Typography>
              {group.models.map((model) => (
                <FormControlLabel
                  key={model.id}
                  value={model.id}
                  disabled={disabled}
                  // A click, not a change: the model that is only shown as current can be saved too
                  control={<Radio onClick={() => model.id !== savedId && onChange(model.id)} />}
                  sx={{ display: 'flex', minHeight: 56, mr: 0, '& .MuiFormControlLabel-label': { minWidth: 0, overflowWrap: 'anywhere' } }}
                  label={
                    <>
                      <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Box component="span" sx={{ minWidth: 0 }}>
                          {model.name}
                        </Box>
                        {model.isDefault && <DefaultModelChip />}
                      </Box>
                      {model.description && (
                        <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
                          {model.description}
                        </Typography>
                      )}
                    </>
                  }
                />
              ))}
            </Box>
          ))}
        </RadioGroup>
      </CardContent>
    </Card>
  );
}
