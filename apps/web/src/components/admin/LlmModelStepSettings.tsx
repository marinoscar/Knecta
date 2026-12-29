import { useId, useState } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Box, FormControlLabel, MenuItem, Switch, TextField, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

import type { AdminLlmModel, DataAgentModelPhase, LlmModelStep, LlmModelSteps } from '../../types';
import { DATA_AGENT_PHASES, effortOptions, PHONE_TOUCH_TARGET } from './DataAgentPhaseSettings';

export interface LlmModelStepSettingsProps {
  providerType: string;
  /** Whether the provider's settings send an effort at all (an OpenAI-compatible server may not take one). */
  sendsEffort: boolean;
  /** The other registered models of the provider. */
  models: Pick<AdminLlmModel, 'model' | 'name'>[];
  steps: LlmModelSteps;
  onChange: (steps: LlmModelSteps) => void;
  disabled?: boolean;
}

/** The number a person typed, inside the range the API takes; nothing for an empty or unreadable field. */
function temperatureOf(text: string): number | undefined {
  const value = Number(text);
  if (text.trim() === '' || Number.isNaN(value)) return undefined;
  return Math.min(2, Math.max(0, value));
}

/**
 * "Step settings (optional)" of one model: closed at first. A step can run on
 * another registered model of the provider, with its own effort and
 * temperature; an empty field leaves the step as it is without a setting.
 */
export function LlmModelStepSettings({ providerType, sendsEffort, models, steps, onChange, disabled }: LlmModelStepSettingsProps) {
  const id = useId();
  const [fine, setFine] = useState(() => Object.values(steps).some((s) => s?.reasoningLevel !== undefined || s?.temperature !== undefined));
  const efforts = sendsEffort ? effortOptions(providerType === 'openai_compatible' ? 'openai' : providerType) : null;
  const changed = Object.keys(steps).length;

  const update = (phase: DataAgentModelPhase, change: LlmModelStep) => {
    const entry: LlmModelStep = { ...steps[phase], ...change };
    // It describes the deployment the step had before.
    if ('model' in change) delete entry.lookupModel;
    if (!entry.model) delete entry.model;
    if (!entry.reasoningLevel) delete entry.reasoningLevel;
    if (entry.temperature === undefined) delete entry.temperature;
    const next = { ...steps };
    if (Object.keys(entry).length > 0) next[phase] = entry;
    else delete next[phase];
    onChange(next);
  };

  return (
    <Accordion variant="outlined" disableGutters sx={{ borderRadius: 1, '&::before': { display: 'none' } }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls={`${id}-steps`}>
        <Box>
          <Typography variant="subtitle2">Step settings (optional)</Typography>
          {changed > 0 && (
            <Typography variant="body2" color="text.secondary">
              {changed === 1 ? '1 step has its own setting' : `${changed} steps have their own settings`}
            </Typography>
          )}
        </Box>
      </AccordionSummary>
      <AccordionDetails id={`${id}-steps`} sx={{ pt: 0 }}>
        <Typography variant="body2" color="text.secondary">
          One answer takes several steps. Each can use another model of this provider.
        </Typography>
        <FormControlLabel
          sx={{ minHeight: 44, my: 0.5 }}
          control={<Switch checked={fine} onChange={(e) => setFine(e.target.checked)} />}
          label={<Typography variant="body2">{efforts ? 'Set effort and temperature too' : 'Set temperature too'}</Typography>}
        />
        {DATA_AGENT_PHASES.map((phase) => {
          const entry = steps[phase.key] ?? {};
          const unknownModel = entry.model !== undefined && !models.some((m) => m.model === entry.model);
          const unknownEffort = entry.reasoningLevel !== undefined && !efforts?.some((o) => o.value === entry.reasoningLevel);
          return (
            <Box
              key={phase.key}
              role="group"
              aria-label={phase.label}
              sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, columnGap: 2, rowGap: 1, alignItems: 'center', mb: { xs: 2.5, sm: fine ? 2.5 : 1.25 } }}
            >
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 500 }}>
                  {phase.label}
                </Typography>
                {phase.deepResearchOnly && (
                  <Typography variant="caption" color="text.secondary">
                    Deep research only
                  </Typography>
                )}
              </Box>
              <TextField
                select
                size="small"
                fullWidth
                disabled={disabled}
                value={entry.model ?? ''}
                onChange={(e) => update(phase.key, { model: e.target.value })}
                SelectProps={{ displayEmpty: true, SelectDisplayProps: { 'aria-label': `${phase.label} model` } }}
                sx={PHONE_TOUCH_TARGET}
              >
                <MenuItem value="">Same model</MenuItem>
                {models.map((m) => (
                  <MenuItem key={m.model} value={m.model}>
                    {m.name}
                  </MenuItem>
                ))}
                {/* A name from before models were registered: kept while nobody changes it. */}
                {unknownModel && <MenuItem value={entry.model}>{entry.model} (not in the list)</MenuItem>}
              </TextField>
              {fine && (
                <Box sx={{ gridColumn: { sm: 2 }, display: 'grid', gridTemplateColumns: efforts ? '1fr 1fr' : '1fr', gap: 1 }}>
                  {efforts && (
                    <TextField
                      select
                      size="small"
                      label="Effort"
                      InputLabelProps={{ shrink: true }}
                      disabled={disabled}
                      value={entry.reasoningLevel ?? ''}
                      onChange={(e) => update(phase.key, { reasoningLevel: e.target.value })}
                      SelectProps={{ displayEmpty: true, SelectDisplayProps: { 'aria-label': `${phase.label} effort` } }}
                      sx={PHONE_TOUCH_TARGET}
                    >
                      <MenuItem value="">Default</MenuItem>
                      {efforts.map((o) => (
                        <MenuItem key={o.value} value={o.value}>
                          {o.label}
                        </MenuItem>
                      ))}
                      {unknownEffort && <MenuItem value={entry.reasoningLevel}>{entry.reasoningLevel}</MenuItem>}
                    </TextField>
                  )}
                  <TextField
                    size="small"
                    type="number"
                    label="Temperature"
                    placeholder="Default"
                    InputLabelProps={{ shrink: true }}
                    disabled={disabled}
                    value={entry.temperature ?? ''}
                    onChange={(e) => update(phase.key, { temperature: temperatureOf(e.target.value) })}
                    inputProps={{ min: 0, max: 2, step: 0.1, 'aria-label': `${phase.label} temperature` }}
                    sx={PHONE_TOUCH_TARGET}
                  />
                </Box>
              )}
            </Box>
          );
        })}
      </AccordionDetails>
    </Accordion>
  );
}
