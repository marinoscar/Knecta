import { useId } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Box, InputAdornment, TextField, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

import type { AdminLlmModel, LlmModelPrices } from '../../types';

/** What the fields hold, as typed. */
export interface ModelFactsForm {
  contextWindow: string;
  inputPerMTok: string;
  outputPerMTok: string;
  cachedInputPerMTok: string;
}

type Fact = keyof ModelFactsForm;

const MAX_CONTEXT_WINDOW = 100_000_000;
const PRICES: { key: Exclude<Fact, 'contextWindow'>; label: string }[] = [
  { key: 'inputPerMTok', label: 'Input price' },
  { key: 'outputPerMTok', label: 'Output price' },
  { key: 'cachedInputPerMTok', label: 'Cached input price' },
];

export function modelFactsForm(model?: Pick<AdminLlmModel, 'contextWindow' | 'prices'> | null): ModelFactsForm {
  const shown = (value: number | null | undefined) => (value == null ? '' : String(value));
  return {
    contextWindow: shown(model?.contextWindow),
    inputPerMTok: shown(model?.prices?.inputPerMTok),
    outputPerMTok: shown(model?.prices?.outputPerMTok),
    cachedInputPerMTok: shown(model?.prices?.cachedInputPerMTok),
  };
}

/** The problem of each field that cannot be saved. */
export function modelFactsProblems(form: ModelFactsForm): Partial<Record<Fact, string>> {
  const problems: Partial<Record<Fact, string>> = {};
  const contextWindow = Number(form.contextWindow);
  if (form.contextWindow.trim() !== '' && !(Number.isInteger(contextWindow) && contextWindow >= 1 && contextWindow <= MAX_CONTEXT_WINDOW)) {
    problems.contextWindow = `Enter a whole number from 1 to ${MAX_CONTEXT_WINDOW.toLocaleString('en-US')}`;
  }
  const anyPrice = PRICES.some(({ key }) => form[key].trim() !== '');
  for (const { key } of PRICES) {
    const price = Number(form[key]);
    if (form[key].trim() === '') {
      if (anyPrice && key !== 'cachedInputPerMTok') problems[key] = 'Enter the input and the output price';
    } else if (!Number.isFinite(price) || price < 0) problems[key] = 'Enter 0 or more';
  }
  return problems;
}

/** The values to send for a form without problems; null where nothing is stated. */
export function modelFactsOf(form: ModelFactsForm): { contextWindow: number | null; prices: LlmModelPrices | null } {
  return {
    contextWindow: form.contextWindow.trim() === '' ? null : Number(form.contextWindow),
    prices:
      form.inputPerMTok.trim() === ''
        ? null
        : {
            inputPerMTok: Number(form.inputPerMTok),
            outputPerMTok: Number(form.outputPerMTok),
            ...(form.cachedInputPerMTok.trim() !== '' && { cachedInputPerMTok: Number(form.cachedInputPerMTok) }),
          },
  };
}

/**
 * "Advanced settings (optional)" of one model: what Knecta's own tables cannot
 * know, for example for a model on a server of one's own. Closed at first. The
 * test does not depend on these values.
 */
export function LlmModelFacts({ form, onChange, disabled }: { form: ModelFactsForm; onChange: (form: ModelFactsForm) => void; disabled?: boolean }) {
  const id = useId();
  const problems = modelFactsProblems(form);
  const stated = [form.contextWindow.trim() !== '' && 'Context window', form.inputPerMTok.trim() !== '' && 'prices'].filter(Boolean).join(' and ');
  return (
    <Accordion variant="outlined" disableGutters sx={{ borderRadius: 1, '&::before': { display: 'none' } }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls={`${id}-facts`}>
        <Box>
          <Typography variant="subtitle2">Advanced settings (optional)</Typography>
          {stated && (
            <Typography variant="body2" color="text.secondary" sx={{ '&::first-letter': { textTransform: 'uppercase' } }}>
              {stated} entered
            </Typography>
          )}
        </Box>
      </AccordionSummary>
      <AccordionDetails id={`${id}-facts`} sx={{ pt: 0 }}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Knecta knows these values for many public models. Enter them for a model on your own server, or when yours differ.
        </Typography>
        <TextField
          fullWidth
          type="number"
          label="Context window"
          value={form.contextWindow}
          disabled={disabled}
          onChange={(e) => onChange({ ...form, contextWindow: e.target.value })}
          error={problems.contextWindow !== undefined}
          helperText={problems.contextWindow ?? 'The most tokens the model reads and writes in one call'}
          inputProps={{ min: 1, max: MAX_CONTEXT_WINDOW, step: 1, inputMode: 'numeric' }}
          InputProps={{ endAdornment: <InputAdornment position="end">tokens</InputAdornment> }}
        />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 2.5, mb: 1.5 }}>
          Prices in US dollars for one million tokens. Knecta uses them for the budget of Deep research and for cost estimates.
        </Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' }, gap: { xs: 2, sm: 1.5 } }}>
          {PRICES.map(({ key, label }) => (
            <TextField
              key={key}
              type="number"
              label={label}
              value={form[key]}
              disabled={disabled}
              onChange={(e) => onChange({ ...form, [key]: e.target.value })}
              error={problems[key] !== undefined}
              helperText={problems[key]}
              inputProps={{ min: 0, step: 'any', inputMode: 'decimal' }}
              InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }}
            />
          ))}
        </Box>
      </AccordionDetails>
    </Accordion>
  );
}
