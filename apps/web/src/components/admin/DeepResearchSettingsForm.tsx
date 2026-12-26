// Deep research (epic #333, DRD.1 #447): `dataAgent.research` in the system
// settings, the limits that bound each run. The mode itself is always offered in
// the chat (#540). Ranges and defaults follow `researchSettingsSchema` in
// apps/api/src/common/schemas/settings.schema.ts, which also checks them on save.
// The investigation loop (`tools`) is the default (#970); a stored `pipeline` shows the switch off.
import { Alert, Box, Button, FormControlLabel, FormHelperText, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { ResearchInvestigationSettings, ResearchSettings } from '../../types';

export const RESEARCH_DEFAULTS: ResearchSettings = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
  investigation: { mode: 'tools', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 10, probeRowCap: 100 },
};

type LimitKey = Exclude<keyof ResearchSettings, 'investigation'>;
type InvestigationLimitKey = Exclude<keyof ResearchInvestigationSettings, 'mode'>;

export interface ResearchLimit<K extends string = LimitKey> {
  key: K;
  label: string;
  help: string;
  min: number;
  max: number;
  /** Whole numbers only (every limit but the spend). */
  integer: boolean;
}

/** The limits in the order the form shows them, with the API's ranges. */
export const RESEARCH_LIMITS: ResearchLimit[] = [
  { key: 'maxSubQuestions', label: 'Most sub-questions', help: 'Smaller questions one question is split into', min: 1, max: 20, integer: true },
  { key: 'maxQueries', label: 'Most queries', help: 'Database queries a run may send, combining steps included', min: 1, max: 100, integer: true },
  { key: 'maxLlmCalls', label: 'Most model calls', help: 'Calls to the AI model in one run', min: 5, max: 200, integer: true },
  { key: 'maxConceptToolCalls', label: 'Most concept look-ups', help: 'Business concept searches while the question is scoped', min: 0, max: 50, integer: true },
  { key: 'maxDurationSeconds', label: 'Most time (seconds)', help: 'The report is written from what was found by then', min: 30, max: 1800, integer: true },
  { key: 'maxParallel', label: 'Sub-questions at once', help: 'How many sub-questions are investigated in parallel', min: 1, max: 8, integer: true },
  { key: 'budgetUsd', label: 'Spend limit per question (USD)', help: 'The run stops before a model call would pass it', min: 0.05, max: 100, integer: false },
  { key: 'intermediateRowCap', label: 'Most rows per step', help: 'Rows kept from one query for the next steps', min: 100, max: 50000, integer: true },
];

/** The limits of the investigation of one sub-question (#858), with the API's ranges. */
export const INVESTIGATION_LIMITS: ResearchLimit<InvestigationLimitKey>[] = [
  { key: 'maxToolCallsPerSubQuestion', label: 'Most steps per sub-question', help: 'Searches, probes and answers the agent may try', min: 4, max: 60, integer: true },
  { key: 'maxProbesPerSubQuestion', label: 'Most probes per sub-question', help: 'Small queries to look at the data; each counts as a query', min: 0, max: 30, integer: true },
  { key: 'probeRowCap', label: 'Most rows per probe', help: 'Rows of one probe the AI model may see', min: 10, max: 500, integer: true },
];

/** The error to show for a limit's text, or null when it is in range. */
export function limitError(limit: Omit<ResearchLimit, 'key'>, text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isFinite(n) && (!limit.integer || Number.isInteger(n)) && n >= limit.min && n <= limit.max;
  if (ok) return null;
  return limit.integer ? `A whole number from ${limit.min} to ${limit.max}` : `An amount from ${limit.min} to ${limit.max}`;
}

function toTexts(settings: ResearchSettings): Record<LimitKey, string> {
  return Object.fromEntries(RESEARCH_LIMITS.map((l) => [l.key, String(settings[l.key])])) as Record<LimitKey, string>;
}

function toInvestigationTexts(settings: ResearchInvestigationSettings): Record<InvestigationLimitKey, string> {
  return Object.fromEntries(INVESTIGATION_LIMITS.map((l) => [l.key, String(settings[l.key])])) as Record<InvestigationLimitKey, string>;
}

export interface DeepResearchSettingsFormProps {
  settings: ResearchSettings | undefined;
  onSave: (research: ResearchSettings) => Promise<void>;
  disabled?: boolean;
}

export function DeepResearchSettingsForm({ settings, onSave, disabled }: DeepResearchSettingsFormProps) {
  const current: ResearchSettings = { ...RESEARCH_DEFAULTS, ...settings };
  const investigation: ResearchInvestigationSettings = { ...RESEARCH_DEFAULTS.investigation!, ...settings?.investigation };
  const [texts, setTexts] = useState(() => toTexts(current));
  const [mode, setMode] = useState(investigation.mode);
  const [investigationTexts, setInvestigationTexts] = useState(() => toInvestigationTexts(investigation));
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setTexts(toTexts(current));
    setMode(investigation.mode);
    setInvestigationTexts(toInvestigationTexts(investigation));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const errors = Object.fromEntries(RESEARCH_LIMITS.map((l) => [l.key, limitError(l, texts[l.key])])) as Record<
    LimitKey,
    string | null
  >;
  const investigationErrors = Object.fromEntries(
    INVESTIGATION_LIMITS.map((l) => [l.key, limitError(l, investigationTexts[l.key])]),
  ) as Record<InvestigationLimitKey, string | null>;
  const invalid = [...Object.values(errors), ...Object.values(investigationErrors)].some((e) => e !== null);
  const nextInvestigation = {
    mode,
    ...Object.fromEntries(INVESTIGATION_LIMITS.map((l) => [l.key, Number(investigationTexts[l.key])])),
  } as ResearchInvestigationSettings;
  const next = {
    ...Object.fromEntries(RESEARCH_LIMITS.map((l) => [l.key, Number(texts[l.key])])),
    investigation: nextInvestigation,
  } as unknown as ResearchSettings;
  const hasChanges =
    RESEARCH_LIMITS.some((l) => next[l.key] !== current[l.key]) ||
    mode !== investigation.mode ||
    INVESTIGATION_LIMITS.some((l) => nextInvestigation[l.key] !== investigation[l.key]);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave(next);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Box>
      <Typography variant="h6" component="h2" gutterBottom>
        Deep research
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Deep research investigates a question in several checked steps: it splits the question into smaller ones, queries
        the data for each, checks the results against each other and writes a report with the evidence behind every
        finding.
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        People choose Standard or Deep research for each question in the chat. Standard is the default.
      </Typography>
      <Alert severity="info" sx={{ mb: 2 }}>
        A Deep research answer takes minutes rather than seconds and spends several times the tokens of a Standard
        answer. It has been tried on a set of field questions, but not yet measured by a benchmark.
      </Alert>

      <Typography variant="subtitle2" component="h3" sx={{ mt: 3 }}>
        Limits of one answer
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        A run stops at the first limit it reaches and writes the report from what it found, saying so.
      </Typography>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
        {RESEARCH_LIMITS.map((limit) => (
          <TextField
            key={limit.key}
            label={limit.label}
            type="number"
            value={texts[limit.key]}
            onChange={(e) => setTexts((t) => ({ ...t, [limit.key]: e.target.value }))}
            disabled={disabled}
            error={errors[limit.key] !== null}
            helperText={errors[limit.key] ?? `${limit.help} (${limit.min} to ${limit.max})`}
            inputProps={{ min: limit.min, max: limit.max, step: limit.integer ? 1 : 0.05 }}
            fullWidth
          />
        ))}
      </Box>

      <Typography variant="subtitle2" component="h3" sx={{ mt: 3 }}>
        Investigation
      </Typography>
      <FormControlLabel
        control={
          <Switch
            checked={mode === 'tools'}
            onChange={(e) => setMode(e.target.checked ? 'tools' : 'pipeline')}
            disabled={disabled}
            inputProps={{ 'aria-describedby': 'research-investigation-help' }}
          />
        }
        label="Let the agent search again and probe"
        sx={{ minHeight: 44 }}
      />
      <FormHelperText id="research-investigation-help" sx={{ mx: 0, mb: 2 }}>
        Off, each sub-question is answered in one pass. On, the agent may search the ontology again and look at small
        samples of the data (probes) before it answers a sub-question. This uses more model calls and more queries,
        within the limits of the run. A probe returns at most the number of rows set here, and the AI model sees those
        rows. Statements are read-only and join only on declared relationships.
      </FormHelperText>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
        {INVESTIGATION_LIMITS.map((limit) => (
          <TextField
            key={limit.key}
            label={limit.label}
            type="number"
            value={investigationTexts[limit.key]}
            onChange={(e) => setInvestigationTexts((t) => ({ ...t, [limit.key]: e.target.value }))}
            disabled={disabled}
            error={investigationErrors[limit.key] !== null}
            helperText={investigationErrors[limit.key] ?? `${limit.help} (${limit.min} to ${limit.max})`}
            inputProps={{ min: limit.min, max: limit.max, step: 1 }}
            fullWidth
          />
        ))}
      </Box>

      <Box sx={{ mt: 3 }}>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={disabled || !hasChanges || invalid || isSaving}
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
        >
          {isSaving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
  );
}
