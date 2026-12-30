import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { AgentPhase, AgentPhaseConfig, AgentPhasesConfig, DataAgentModelPhase, SemanticModelPhase } from '../../types';

/** Small fields are 40 px high; on a phone they grow to a 44 px touch target. */
export const PHONE_TOUCH_TARGET = {
  '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 40 } },
  '& .MuiInputLabel-root:not(.MuiInputLabel-shrink)': { mt: { xs: '2px', sm: 0 } },
};

/**
 * Phases in pipeline order, with their default effort (DA2.9), as the API lists
 * them (`apps/api/src/common/types/agent-phases.ts`, `llm/phase-defaults.ts`).
 * `deepResearchOnly`: only a Deep research run calls the phase (DRD.1, #447).
 */
export const DATA_AGENT_PHASES: Array<{
  key: DataAgentModelPhase;
  label: string;
  defaultEffort: string;
  deepResearchOnly?: boolean;
}> = [
  { key: 'router', label: 'Router', defaultEffort: 'lowest' },
  { key: 'planner', label: 'Planner', defaultEffort: 'provider setting' },
  { key: 'sql', label: 'SQL and analysis code', defaultEffort: 'provider setting' },
  { key: 'repair', label: 'SQL repair', defaultEffort: 'lowest' },
  { key: 'verifier', label: 'Verifier', defaultEffort: 'low' },
  { key: 'explainer', label: 'Explainer', defaultEffort: 'lowest' },
  { key: 'chart', label: 'Chart', defaultEffort: 'lowest' },
  { key: 'research_scope', label: 'Research scope', defaultEffort: 'provider setting', deepResearchOnly: true },
  { key: 'research_reflect', label: 'Research reflection', defaultEffort: 'low', deepResearchOnly: true },
  { key: 'research_investigate', label: 'Research investigation', defaultEffort: 'provider setting', deepResearchOnly: true },
];

/**
 * Phases of semantic model generation and authoring, in the order the API
 * lists them (`SEMANTIC_MODEL_PHASES`). Every one inherits the provider's
 * effort unless set (`SEMANTIC_MODEL_PHASE_EFFORT_DEFAULTS`).
 */
export const SEMANTIC_MODEL_PHASES: Array<{ key: SemanticModelPhase; label: string; defaultEffort: string; note?: string }> = [
  { key: 'describe', label: 'Describe', defaultEffort: 'provider setting', note: 'Tables and fields' },
  { key: 'relationships', label: 'Relationships', defaultEffort: 'provider setting' },
  { key: 'metrics', label: 'Metrics', defaultEffort: 'provider setting' },
  { key: 'verifier', label: 'Verifier', defaultEffort: 'provider setting' },
  { key: 'repair', label: 'Repair', defaultEffort: 'provider setting' },
  { key: 'domains', label: 'Domains', defaultEffort: 'provider setting' },
  { key: 'suggest', label: 'Suggestions', defaultEffort: 'provider setting', note: 'Synonyms and descriptions' },
  { key: 'queryDraft', label: 'Query draft', defaultEffort: 'provider setting', note: 'Ask AI for the query of a table' },
];

type PhaseRow = { key: AgentPhase; label: string; defaultEffort: string; deepResearchOnly?: boolean; note?: string };

const ANTHROPIC_NOTE = {
  dataAgent: ' Thinking stays off for the router, planner, SQL, chart, research scope and research reflection phases, which need forced tool calls.',
  semanticModel: ' Thinking stays off for the relationships, domains, suggestions and query draft phases, which need structured output.',
} as const;

/** The efforts a provider type takes; null when none is sent. */
export function effortOptions(providerType: string): { value: string; label: string }[] | null {
  if (providerType === 'openai' || providerType === 'azure_openai') {
    return ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((v) => ({
      value: v,
      label: v === 'xhigh' ? 'Extra high' : v.charAt(0).toUpperCase() + v.slice(1),
    }));
  }
  if (providerType === 'anthropic') {
    return [
      { value: 'adaptive', label: 'Adaptive thinking' },
      { value: '4096', label: 'Thinking, 4,096 tokens' },
      { value: '16000', label: 'Thinking, 16,000 tokens' },
    ];
  }
  // Snowflake Cortex, Databricks: no effort control is sent. An OpenAI-compatible server gets one only when its provider says so.
  return null;
}

interface DataAgentPhaseSettingsProps {
  providerType: string;
  phases: AgentPhasesConfig | undefined;
  onChange: (phases: AgentPhasesConfig) => void;
  disabled?: boolean;
  /** Which agent's phases to list; the Data Agent's by default. */
  agent?: 'dataAgent' | 'semanticModel';
}

/**
 * "Advanced: per phase" for one provider of an agent: effort per phase, and
 * for semantic models also the model. The Data Agent's models are registered
 * under LLM providers (#1391). An empty field uses the provider-level value or
 * the default.
 */
export function DataAgentPhaseSettings({
  providerType,
  phases,
  onChange,
  disabled,
  agent = 'dataAgent',
}: DataAgentPhaseSettingsProps) {
  const rows: PhaseRow[] = agent === 'semanticModel' ? SEMANTIC_MODEL_PHASES : DATA_AGENT_PHASES;
  const options = effortOptions(providerType);
  const current = phases ?? {};
  const withModel = agent === 'semanticModel';
  // A model the Data Agent had here before #1391 is no longer used: it is kept as stored and not counted.
  const overrides = Object.values(current).filter((entry) => entry && Object.keys(entry).some((k) => withModel || k !== 'model')).length;

  const updatePhase = (phase: AgentPhase, updates: Partial<AgentPhaseConfig>) => {
    const entry: AgentPhaseConfig = { ...current[phase], ...updates };
    (Object.keys(entry) as (keyof AgentPhaseConfig)[]).forEach((k) => {
      if (entry[k] === '' || entry[k] === undefined) delete entry[k];
    });
    const next: AgentPhasesConfig = { ...current };
    if (Object.keys(entry).length > 0) next[phase] = entry;
    else delete next[phase];
    onChange(next);
  };

  return (
    <Accordion variant="outlined" disableGutters sx={{ mt: 1 }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls={`${providerType}-phases`}>
        <Box>
          <Typography variant="subtitle2">Advanced: per phase</Typography>
          <Typography variant="body2" color="text.secondary">
            {overrides === 0 ? 'Using defaults' : `${overrides} phase${overrides === 1 ? '' : 's'} customised`}
          </Typography>
        </Box>
      </AccordionSummary>
      <AccordionDetails id={`${providerType}-phases`}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Leave a field empty to use the provider setting above or the default.
          {options && providerType !== 'anthropic' &&
            ' An effort the model does not accept is sent as the nearest value it accepts.'}
          {providerType === 'anthropic' && ANTHROPIC_NOTE[agent]}
        </Typography>

        {rows.map((phase) => {
          const entry = current[phase.key] ?? {};
          return (
            <Box
              key={phase.key}
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', sm: withModel ? '10rem 1fr 1fr' : '10rem 1fr' },
                gap: 2,
                alignItems: 'center',
                mb: 2,
              }}
            >
              <Box>
                <Typography variant="body2" fontWeight={500}>
                  {phase.label}
                </Typography>
                {phase.note && (
                  <Typography variant="caption" color="text.secondary">
                    {phase.note}
                  </Typography>
                )}
                {phase.deepResearchOnly && (
                  <Typography variant="caption" color="text.secondary">
                    Deep research only
                  </Typography>
                )}
              </Box>
              {withModel && (
                <TextField
                  size="small"
                  // The row names the phase; the full name would be cut off on a phone.
                  label="Model"
                  value={entry.model ?? ''}
                  placeholder="Provider model"
                  onChange={(e) => updatePhase(phase.key, { model: e.target.value })}
                  disabled={disabled}
                  inputProps={{ maxLength: 100, 'aria-label': `${phase.label} model` }}
                  sx={PHONE_TOUCH_TARGET}
                />
              )}
              {options ? (
                <FormControl size="small" sx={PHONE_TOUCH_TARGET}>
                  <InputLabel id={`${providerType}-${phase.key}-effort`}>Effort</InputLabel>
                  <Select
                    labelId={`${providerType}-${phase.key}-effort`}
                    label="Effort"
                    SelectDisplayProps={{ 'aria-label': `${phase.label} effort`, 'aria-labelledby': undefined }}
                    value={entry.reasoningLevel ?? ''}
                    onChange={(e) => updatePhase(phase.key, { reasoningLevel: e.target.value })}
                    disabled={disabled}
                  >
                    <MenuItem value="">{`Default (${phase.defaultEffort})`}</MenuItem>
                    {options.map((opt) => (
                      <MenuItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
              ) : (
                <Typography variant="body2" color="text.secondary">
                  No effort setting for this provider
                </Typography>
              )}
            </Box>
          );
        })}

        <Button
          variant="text"
          onClick={() => onChange({})}
          disabled={disabled || overrides === 0}
          sx={{ minHeight: 44 }}
        >
          Reset to defaults
        </Button>
      </AccordionDetails>
    </Accordion>
  );
}
