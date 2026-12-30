// Semantic model generation settings an administrator changes on a screen
// (SMQ.21, #484): `semanticModel.profiling.randomSample` (#1345),
// `semanticModel.evidence` (#1347, #1348, #1349),
// `semanticModel.domains`, `semanticModel.crossSource`
// (SMC.10, #645), `semanticModel.traces` (#741), `semanticModel.llm` (the
// time limit, #828, and the output token limit, #845) and
// `semanticModel.context` (what a context file may be, #1337, and how much of a
// context one call reads, #1339) in the system settings.
// Ranges and defaults follow `semanticModelDomainsSettingsSchema`,
// `semanticModelCrossSourceSettingsSchema`, `semanticModelTracesSettingsSchema`,
// `semanticModelLlmSettingsSchema` and the context settings schema in
// apps/api/src/common/schemas/settings.schema.ts, which checks them on save.
import { Box, Button, FormControlLabel, FormHelperText, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { QueryHistorySystemSettings, SemanticModelContextFilesSettings, SemanticModelCrossSourceSettings, SemanticModelDomainsSettings, SemanticModelLlmSettings, SemanticModelQueryDatasetsSettings, SemanticModelSystemSettings, SemanticModelTracesSettings } from '../../types';
import { retentionDaysError } from './retentionDays';
import { callTimeoutError, maxOutputTokensError } from './LiveActivitySettingsForm';

export const DOMAINS_DEFAULTS: SemanticModelDomainsSettings = { enabled: true, max: 12 };
export const DOMAINS_MAX_RANGE = { min: 2, max: 30 } as const;

export const CROSS_SOURCE_DEFAULTS: SemanticModelCrossSourceSettings = { enabled: true, sampleKeys: 5000, maxCandidates: 40 };
export const SAMPLE_KEYS_RANGE = { min: 100, max: 100000 } as const;
export const MAX_CANDIDATES_RANGE = { min: 0, max: 200 } as const;

export const MIN_FINGERPRINTS_DEFAULT = 3;
export const MIN_FINGERPRINTS_RANGE = { min: 1, max: 100 } as const;

export const QUERY_HISTORY_DEFAULTS: QueryHistorySystemSettings = { enabled: false, defaultDays: 90, maxStatements: 50000 };
export const HISTORY_DEFAULT_DAYS_RANGE = { min: 7, max: 365 } as const;
export const MAX_STATEMENTS_RANGE = { min: 1000, max: 500000 } as const;

export const TRACES_DEFAULTS: SemanticModelTracesSettings = { retentionDays: 90 };
export const SEMANTIC_LLM_DEFAULTS: SemanticModelLlmSettings = { callTimeoutSeconds: 120, maxOutputTokens: 16000 };

export const CONTEXT_FILES_DEFAULTS: SemanticModelContextFilesSettings = { maxPdfMb: 50, maxPages: 1000 };
export const MAX_PDF_MB_RANGE = { min: 1, max: 50 } as const;
export const MAX_PAGES_RANGE = { min: 10, max: 5000 } as const;

/** `semanticModel.context.wholeShare` and `callShare` (#1339), shown as whole percentages. */
export const CONTEXT_SHARES_DEFAULTS = { wholeShare: 0.25, callShare: 0.4 } as const;
export const WHOLE_SHARE_RANGE = { min: 5, max: 90 } as const;
export const CALL_SHARE_RANGE = { min: 10, max: 90 } as const;
/** 0.29 is 29, not 28.999999999999996. */
const percentOf = (share: number) => Number((share * 100).toFixed(2));
const shareOf = (percent: string) => Number((Number(percent) / 100).toFixed(4));

/** The error for a number's text, or null when it is a whole number in the range. */
function wholeNumberError(text: string, { min, max }: { min: number; max: number }): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max;
  return ok ? null : `A whole number from ${min} to ${max}`;
}

/** The error for the "Most domains per model" text, or null when it is in range. */
export const maxDomainsError = (text: string) => wholeNumberError(text, DOMAINS_MAX_RANGE);
/** The error for the "Most distinct key values read per check" text, or null when it is in range. */
export const sampleKeysError = (text: string) => wholeNumberError(text, SAMPLE_KEYS_RANGE);
/** The error for the "Most pairs checked per run" text, or null when it is in range. */
export const maxCandidatesError = (text: string) => wholeNumberError(text, MAX_CANDIDATES_RANGE);

/** What a save sends: only the blocks that changed, and of `evidence`, `crossSource`, `llm` and `context` only the keys that changed. */
export interface SemanticModelSettingsChanges {
  domains?: SemanticModelDomainsSettings;
  crossSource?: Partial<SemanticModelCrossSourceSettings>;
  traces?: SemanticModelTracesSettings;
  llm?: Partial<SemanticModelLlmSettings>;
  profiling?: { randomSample: boolean };
  evidence?: { enabled?: boolean; views?: { enabled: boolean }; minFingerprints?: number; queryHistory?: Partial<QueryHistorySystemSettings> };
  context?: { files?: Partial<SemanticModelContextFilesSettings>; wholeShare?: number; callShare?: number };
}

export interface SemanticModelSettingsFormProps {
  /** `semanticModel.profiling`; undefined on an API that does not return it (the default shows). */
  profiling?: SemanticModelSystemSettings['profiling'];
  /** `semanticModel.evidence`; undefined on an API that does not return it (the defaults show). */
  evidence?: SemanticModelSystemSettings['evidence'];
  /** `semanticModel.domains`; undefined on an API that does not return it (the defaults show). */
  domains: SemanticModelDomainsSettings | undefined;
  /** `semanticModel.crossSource`; undefined on an API that does not return it (the defaults show). */
  crossSource?: SemanticModelCrossSourceSettings;
  /** `semanticModel.traces`; undefined on an API that does not return it (the default shows). */
  traces?: Partial<SemanticModelTracesSettings>;
  /** `semanticModel.llm`; undefined on an API that does not return it (the defaults show). */
  llm?: Partial<SemanticModelLlmSettings>;
  /** `semanticModel.context.files`; undefined on an API that does not return it (the defaults show). */
  contextFiles?: Partial<SemanticModelContextFilesSettings>;
  /** `semanticModel.context.wholeShare` and `callShare`; undefined on an API that does not return them (the defaults show). */
  wholeShare?: number;
  callShare?: number;
  onSave: (changes: SemanticModelSettingsChanges) => Promise<void>;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled?: boolean;
  /** `semanticModel.queryDatasets` (#672); the card shows only with `onSaveQueryDatasets`. */
  queryDatasets?: SemanticModelSystemSettings['queryDatasets'];
  onSaveQueryDatasets?: (queryDatasets: SemanticModelQueryDatasetsSettings) => Promise<void>;
}

export function SemanticModelSettingsForm({ profiling, evidence, domains, crossSource, traces, llm, contextFiles, wholeShare, callShare, onSave, disabled, queryDatasets, onSaveQueryDatasets }: SemanticModelSettingsFormProps) {
  const currentRandom = profiling?.randomSample ?? true;
  const [randomSample, setRandomSample] = useState(currentRandom);
  const currentEvidence = evidence?.enabled ?? true;
  const [evidenceOn, setEvidenceOn] = useState(currentEvidence);
  const currentViews = evidence?.views?.enabled ?? true;
  const [viewsOn, setViewsOn] = useState(currentViews);
  const currentFingerprints = evidence?.minFingerprints ?? MIN_FINGERPRINTS_DEFAULT;
  const [minFingerprints, setMinFingerprints] = useState(String(currentFingerprints));
  const currentHistory = { ...QUERY_HISTORY_DEFAULTS, ...evidence?.queryHistory };
  const [historyOn, setHistoryOn] = useState(currentHistory.enabled);
  const [historyDays, setHistoryDays] = useState(String(currentHistory.defaultDays));
  const [maxStatements, setMaxStatements] = useState(String(currentHistory.maxStatements));
  const current = { ...DOMAINS_DEFAULTS, ...domains };
  const [enabled, setEnabled] = useState(current.enabled);
  const [max, setMax] = useState(String(current.max));
  const currentCross = { ...CROSS_SOURCE_DEFAULTS, ...crossSource };
  const [crossEnabled, setCrossEnabled] = useState(currentCross.enabled);
  const [sampleKeys, setSampleKeys] = useState(String(currentCross.sampleKeys));
  const [maxCandidates, setMaxCandidates] = useState(String(currentCross.maxCandidates));
  const currentTraces = { ...TRACES_DEFAULTS, ...traces };
  const [traceDays, setTraceDays] = useState(String(currentTraces.retentionDays));
  const currentLlm = { ...SEMANTIC_LLM_DEFAULTS, ...llm };
  const [callTimeout, setCallTimeout] = useState(String(currentLlm.callTimeoutSeconds));
  const [maxTokens, setMaxTokens] = useState(String(currentLlm.maxOutputTokens));
  const currentFiles = { ...CONTEXT_FILES_DEFAULTS, ...contextFiles };
  const [maxPdfMb, setMaxPdfMb] = useState(String(currentFiles.maxPdfMb));
  const [maxPages, setMaxPages] = useState(String(currentFiles.maxPages));
  const currentWhole = percentOf(wholeShare ?? CONTEXT_SHARES_DEFAULTS.wholeShare);
  const [whole, setWhole] = useState(String(currentWhole));
  const currentCall = percentOf(callShare ?? CONTEXT_SHARES_DEFAULTS.callShare);
  const [call, setCall] = useState(String(currentCall));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setRandomSample(currentRandom);
    setEvidenceOn(currentEvidence);
    setViewsOn(currentViews);
    setMinFingerprints(String(currentFingerprints));
    setHistoryOn(currentHistory.enabled);
    setHistoryDays(String(currentHistory.defaultDays));
    setMaxStatements(String(currentHistory.maxStatements));
    setEnabled(current.enabled);
    setMax(String(current.max));
    setCrossEnabled(currentCross.enabled);
    setSampleKeys(String(currentCross.sampleKeys));
    setMaxCandidates(String(currentCross.maxCandidates));
    setTraceDays(String(currentTraces.retentionDays));
    setCallTimeout(String(currentLlm.callTimeoutSeconds));
    setMaxTokens(String(currentLlm.maxOutputTokens));
    setMaxPdfMb(String(currentFiles.maxPdfMb));
    setMaxPages(String(currentFiles.maxPages));
    setWhole(String(currentWhole));
    setCall(String(currentCall));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiling, evidence, domains, crossSource, traces, llm, contextFiles, wholeShare, callShare]);

  const maxError = maxDomainsError(max);
  const sampleError = sampleKeysError(sampleKeys);
  const candidatesError = maxCandidatesError(maxCandidates);
  const traceDaysError = retentionDaysError(traceDays);
  const timeoutError = callTimeoutError(callTimeout);
  const maxTokensError = maxOutputTokensError(maxTokens);
  const pdfMbError = wholeNumberError(maxPdfMb, MAX_PDF_MB_RANGE);
  const pagesError = wholeNumberError(maxPages, MAX_PAGES_RANGE);
  const fingerprintsError = wholeNumberError(minFingerprints, MIN_FINGERPRINTS_RANGE);
  const historyDaysError = wholeNumberError(historyDays, HISTORY_DEFAULT_DAYS_RANGE);
  const statementsError = wholeNumberError(maxStatements, MAX_STATEMENTS_RANGE);
  const wholeChanged = Number(whole) !== currentWhole;
  const callChanged = Number(call) !== currentCall;
  // A stored share need not be a whole percentage: only a new one must be
  const wholeError = wholeChanged || whole.trim() === '' ? wholeNumberError(whole, WHOLE_SHARE_RANGE) : null;
  const callError = (callChanged || call.trim() === '' ? wholeNumberError(call, CALL_SHARE_RANGE) : null) ?? (wholeError === null && Number(call) < Number(whole) ? 'Not less than the share above' : null);
  const invalid = [fingerprintsError, historyDaysError, statementsError, maxError, sampleError, candidatesError, traceDaysError, timeoutError, maxTokensError, pdfMbError, pagesError, wholeError, callError].some((e) => e !== null);

  const domainsChanged = enabled !== current.enabled || Number(max) !== current.max;
  const crossChanges: Partial<SemanticModelCrossSourceSettings> = {
    ...(crossEnabled !== currentCross.enabled && { enabled: crossEnabled }),
    ...(Number(sampleKeys) !== currentCross.sampleKeys && { sampleKeys: Number(sampleKeys) }),
    ...(Number(maxCandidates) !== currentCross.maxCandidates && { maxCandidates: Number(maxCandidates) }),
  };
  const crossChanged = Object.keys(crossChanges).length > 0;
  const tracesChanged = Number(traceDays) !== currentTraces.retentionDays;
  const llmChanges: Partial<SemanticModelLlmSettings> = {
    ...(Number(callTimeout) !== currentLlm.callTimeoutSeconds && { callTimeoutSeconds: Number(callTimeout) }),
    ...(Number(maxTokens) !== currentLlm.maxOutputTokens && { maxOutputTokens: Number(maxTokens) }),
  };
  const llmChanged = Object.keys(llmChanges).length > 0;

  const profilingChanged = randomSample !== currentRandom;
  const historyChanges: Partial<QueryHistorySystemSettings> = {
    ...(historyOn !== currentHistory.enabled && { enabled: historyOn }),
    ...(Number(historyDays) !== currentHistory.defaultDays && { defaultDays: Number(historyDays) }),
    ...(Number(maxStatements) !== currentHistory.maxStatements && { maxStatements: Number(maxStatements) }),
  };
  const evidenceChanges: NonNullable<SemanticModelSettingsChanges['evidence']> = {
    ...(evidenceOn !== currentEvidence && { enabled: evidenceOn }),
    ...(viewsOn !== currentViews && { views: { enabled: viewsOn } }),
    ...(Number(minFingerprints) !== currentFingerprints && { minFingerprints: Number(minFingerprints) }),
    ...(Object.keys(historyChanges).length > 0 && { queryHistory: historyChanges }),
  };
  const evidenceChanged = Object.keys(evidenceChanges).length > 0;
  const filesChanges: Partial<SemanticModelContextFilesSettings> = {
    ...(Number(maxPdfMb) !== currentFiles.maxPdfMb && { maxPdfMb: Number(maxPdfMb) }),
    ...(Number(maxPages) !== currentFiles.maxPages && { maxPages: Number(maxPages) }),
  };
  const contextChanges: NonNullable<SemanticModelSettingsChanges['context']> = {
    ...(Object.keys(filesChanges).length > 0 && { files: filesChanges }),
    ...(wholeChanged && { wholeShare: shareOf(whole) }),
    ...(callChanged && { callShare: shareOf(call) }),
  };
  const contextChanged = Object.keys(contextChanges).length > 0;

  /** The fields that go off with a switch: a value out of range there could not be corrected. */
  const resetHistoryErrors = () => {
    if (historyDaysError !== null) setHistoryDays(String(currentHistory.defaultDays));
    if (statementsError !== null) setMaxStatements(String(currentHistory.maxStatements));
  };
  const switchHistory = (on: boolean) => {
    setHistoryOn(on);
    if (!on) resetHistoryErrors();
  };

  const switchEvidence = (on: boolean) => {
    setEvidenceOn(on);
    if (!on) resetHistoryErrors();
    // As in switchCross: the disabled field must not block the save
    if (!on && fingerprintsError !== null) setMinFingerprints(String(currentFingerprints));
  };

  const switchCross = (on: boolean) => {
    setCrossEnabled(on);
    // Off disables the field: a value out of range there could not be corrected and would block the save.
    if (!on && candidatesError !== null) setMaxCandidates(String(currentCross.maxCandidates));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        ...(profilingChanged && { profiling: { randomSample } }),
        ...(evidenceChanged && { evidence: evidenceChanges }),
        ...(domainsChanged && { domains: { enabled, max: Number(max) } }),
        ...(crossChanged && { crossSource: crossChanges }),
        ...(tracesChanged && { traces: { retentionDays: Number(traceDays) } }),
        ...(llmChanged && { llm: llmChanges }),
        ...(contextChanged && { context: contextChanges }),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Box>
      <Box component="section" aria-labelledby="semantic-model-context-evidence-heading" sx={{ mb: 4 }}>
        <Typography variant="h6" component="h2" id="semantic-model-context-evidence-heading" gutterBottom>
          Context and evidence
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          What Knecta reads before it writes a semantic model: the files and notes that people add, SQL that people wrote, and a sample of the data.
        </Typography>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Box component="section" aria-labelledby="semantic-model-context-files-heading">
            <Typography variant="subtitle1" component="h3" id="semantic-model-context-files-heading" gutterBottom>
              Context files
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Files that people add to the context of a semantic model. Knecta reads their text and does not keep the files.
            </Typography>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <TextField
                label="Largest PDF (MB)"
                type="number"
                value={maxPdfMb}
                onChange={(e) => setMaxPdfMb(e.target.value)}
                disabled={disabled}
                error={pdfMbError !== null}
                helperText={pdfMbError ?? 'A larger PDF is not read (1 to 50)'}
                inputProps={{ ...MAX_PDF_MB_RANGE, step: 1 }}
                sx={{ width: { xs: '100%', sm: 360 } }}
              />
              <TextField
                label="Most pages of a PDF"
                type="number"
                value={maxPages}
                onChange={(e) => setMaxPages(e.target.value)}
                disabled={disabled}
                error={pagesError !== null}
                helperText={pagesError ?? 'A PDF with more pages is not read (10 to 5000)'}
                inputProps={{ ...MAX_PAGES_RANGE, step: 1 }}
                sx={{ width: { xs: '100%', sm: 360 } }}
              />
            </Box>
          </Box>
          <Box component="section" aria-labelledby="semantic-model-context-size-heading">
            <Typography variant="subtitle1" component="h3" id="semantic-model-context-size-heading" gutterBottom>
              Large contexts
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Every step reads all of a small context. Of a large one, each step reads the notes, the general parts and the parts about its tables. Both limits are shares of what the AI model reads in one call.
            </Typography>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <TextField
                label="Read all of a context up to (%)"
                type="number"
                value={whole}
                onChange={(e) => setWhole(e.target.value)}
                disabled={disabled}
                error={wholeError !== null}
                helperText={wholeError ?? 'A larger context is read in parts (5 to 90)'}
                inputProps={{ ...WHOLE_SHARE_RANGE, step: 1 }}
                sx={{ width: { xs: '100%', sm: 360 } }}
              />
              <TextField
                label="Most context in one call (%)"
                type="number"
                value={call}
                onChange={(e) => setCall(e.target.value)}
                disabled={disabled}
                error={callError !== null}
                helperText={callError ?? 'Of a large context. Parts that do not fit are left out and counted in the run report (10 to 90)'}
                inputProps={{ ...CALL_SHARE_RANGE, step: 1 }}
                sx={{ width: { xs: '100%', sm: 360 } }}
              />
            </Box>
          </Box>
          <Box component="section" aria-labelledby="semantic-model-evidence-heading">
            <Typography variant="subtitle1" component="h3" id="semantic-model-evidence-heading" gutterBottom>
              Learn from how the data is used
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              SQL that people wrote shows how tables are joined, filtered and calculated. Knecta keeps the tables, columns, formulas and common filter values it finds, never the whole query.
            </Typography>
            <FormControlLabel
              control={<Switch checked={evidenceOn} onChange={(e) => switchEvidence(e.target.checked)} disabled={disabled} inputProps={{ 'aria-describedby': 'semantic-model-evidence-help' }} />}
              label="Learn from existing SQL"
              sx={{ minHeight: 44 }}
            />
            <FormHelperText id="semantic-model-evidence-help" sx={{ mt: 0, ml: 0 }}>
              When a model is generated, Knecta reads the SQL files of its context and the views of the database. Off: the step is skipped. SQL files are still used as context.
            </FormHelperText>
            <FormControlLabel
              control={<Switch checked={viewsOn} onChange={(e) => setViewsOn(e.target.checked)} disabled={disabled || !evidenceOn} inputProps={{ 'aria-describedby': 'semantic-model-evidence-views-help' }} />}
              label="Read view definitions"
              sx={{ minHeight: 44, mt: 1 }}
            />
            <FormHelperText id="semantic-model-evidence-views-help" sx={{ mt: 0, ml: 0 }}>
              Reads the views in the schemas of the selected tables, at most 2,000 per run. Their SQL is not stored. Off: only SQL files are used.
            </FormHelperText>
            {/* Above the field: inside its border a phone would cut it */}
            <Typography component="label" htmlFor="evidence-min-fingerprints" variant="body2" sx={{ display: 'block', mt: 2, mb: 1 }}>
              Statements that must show the same join before it is suggested
            </Typography>
            <TextField
              id="evidence-min-fingerprints"
              type="number"
              value={minFingerprints}
              onChange={(e) => setMinFingerprints(e.target.value)}
              disabled={disabled || !evidenceOn}
              error={fingerprintsError !== null}
              helperText={fingerprintsError ?? 'Different statements of past queries (1 to 100). A join in a view or a SQL file is always tried, and every join is checked on the data.'}
              inputProps={{ ...MIN_FINGERPRINTS_RANGE, step: 1 }}
              sx={{ width: { xs: '100%', sm: 360 } }}
            />

            <Typography variant="subtitle2" component="h4" sx={{ mt: 3, fontWeight: 600 }}>
              Query history
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              The queries that people ran on a data source, which it keeps itself. For Snowflake only. It is off until it has been checked on a real warehouse, which has not been done yet. If you switch it on, try it on one connection first.
            </Typography>
            <FormControlLabel
              control={<Switch checked={historyOn} onChange={(e) => switchHistory(e.target.checked)} disabled={disabled || !evidenceOn} inputProps={{ 'aria-describedby': 'semantic-model-evidence-history-help' }} />}
              label="Allow query history"
              sx={{ minHeight: 44 }}
            />
            <FormHelperText id="semantic-model-evidence-history-help" sx={{ mt: 0, ml: 0 }}>
              On: people who may edit connections can switch it on for each connection. Knecta keeps neither the text of a query nor who ran it. Off: no history is read.
            </FormHelperText>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, mt: 3 }}>
              <TextField
                label="Days a connection starts with"
                type="number"
                value={historyDays}
                onChange={(e) => setHistoryDays(e.target.value)}
                disabled={disabled || !evidenceOn || !historyOn}
                error={historyDaysError !== null}
                helperText={historyDaysError ?? 'How far back Knecta reads (7 to 365). Each connection can have its own number.'}
                inputProps={{ ...HISTORY_DEFAULT_DAYS_RANGE, step: 1 }}
                sx={{ width: { xs: '100%', sm: 360 } }}
              />
              <TextField
                label="Most queries read per connection"
                type="number"
                value={maxStatements}
                onChange={(e) => setMaxStatements(e.target.value)}
                disabled={disabled || !evidenceOn || !historyOn}
                error={statementsError !== null}
                helperText={statementsError ?? 'In one run, the newest first (1000 to 500000)'}
                inputProps={{ ...MAX_STATEMENTS_RANGE, step: 1 }}
                sx={{ width: { xs: '100%', sm: 360 } }}
              />
            </Box>
          </Box>
          <Box component="section" aria-labelledby="semantic-model-profiling-heading">
            <Typography variant="subtitle1" component="h3" id="semantic-model-profiling-heading" gutterBottom>
              Sample of the data
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Before a model is generated, Knecta reads a sample of the rows of each table.
            </Typography>
            <FormControlLabel
              control={<Switch checked={randomSample} onChange={(e) => setRandomSample(e.target.checked)} disabled={disabled} inputProps={{ 'aria-describedby': 'semantic-model-profiling-help' }} />}
              label="Profile random rows"
              sx={{ minHeight: 44 }}
            />
            <FormHelperText id="semantic-model-profiling-help" sx={{ mt: 0, ml: 0 }}>
              Random rows show a large table better than its first rows. Where a data source cannot give random rows, and with this off, the first rows are read.
            </FormHelperText>
          </Box>
        </Box>
      </Box>

      <Box component="section" aria-labelledby="semantic-model-domains-heading">
        <Typography variant="h6" component="h2" id="semantic-model-domains-heading" gutterBottom>
          Domains
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          A domain is a part of the business, such as Sales or Finance, that groups the tables that belong together. People can always edit domains by hand.
        </Typography>

        <FormControlLabel
          control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} inputProps={{ 'aria-describedby': 'semantic-model-domains-help' }} />}
          label="Suggest domains with AI"
          sx={{ minHeight: 44 }}
        />
        <FormHelperText id="semantic-model-domains-help" sx={{ mt: 0, ml: 0 }}>
          When a model is generated, Knecta suggests a business domain for each table. Costs one model call per run.
        </FormHelperText>

        <TextField
          label="Most domains per model"
          type="number"
          value={max}
          onChange={(e) => setMax(e.target.value)}
          disabled={disabled}
          error={maxError !== null}
          helperText={maxError ?? 'A suggestion never holds more domains than this'}
          inputProps={{ min: DOMAINS_MAX_RANGE.min, max: DOMAINS_MAX_RANGE.max, step: 1 }}
          sx={{ mt: 3, width: { xs: '100%', sm: 280 } }}
        />
      </Box>

      <Box component="section" aria-labelledby="semantic-model-cross-source-heading" sx={{ mt: 4 }}>
        <Typography variant="h6" component="h2" id="semantic-model-cross-source-heading" gutterBottom>
          Relationships between connections
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          For a model that reads tables from several connections.
        </Typography>

        <FormControlLabel
          control={<Switch checked={crossEnabled} onChange={(e) => switchCross(e.target.checked)} disabled={disabled} inputProps={{ 'aria-describedby': 'semantic-model-cross-source-help' }} />}
          label="Find relationships between connections"
          sx={{ minHeight: 44 }}
        />
        <FormHelperText id="semantic-model-cross-source-help" sx={{ mt: 0, ml: 0 }}>
          Knecta compares sampled key values of two connections in memory and stores none of them. Off: a new run looks for none; checking an existing one again still works.
        </FormHelperText>

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, mt: 3 }}>
          <TextField
            label="Most distinct key values read per check"
            type="number"
            value={sampleKeys}
            onChange={(e) => setSampleKeys(e.target.value)}
            // Not tied to the switch: checking an existing relationship again reads keys too.
            disabled={disabled}
            error={sampleError !== null}
            helperText={sampleError ?? 'Also used when a relationship is checked again (100 to 100000)'}
            inputProps={{ ...SAMPLE_KEYS_RANGE, step: 1 }}
            sx={{ width: { xs: '100%', sm: 360 } }}
          />
          <TextField
            label="Most pairs checked per run"
            type="number"
            value={maxCandidates}
            onChange={(e) => setMaxCandidates(e.target.value)}
            disabled={disabled || !crossEnabled}
            error={candidatesError !== null}
            helperText={candidatesError ?? '0 means none (0 to 200)'}
            inputProps={{ ...MAX_CANDIDATES_RANGE, step: 1 }}
            sx={{ width: { xs: '100%', sm: 360 } }}
          />
        </Box>
      </Box>

      <Box component="section" aria-labelledby="semantic-model-traces-heading" sx={{ mt: 4 }}>
        <Typography variant="h6" component="h2" id="semantic-model-traces-heading" gutterBottom>
          AI suggestions and drafts
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Knecta keeps a trace of each AI suggestion and draft: what was asked, what the model read and what it answered.
        </Typography>
        <TextField
          label="Keep AI suggestion and draft traces for (days)"
          type="number"
          value={traceDays}
          onChange={(e) => setTraceDays(e.target.value)}
          disabled={disabled}
          error={traceDaysError !== null}
          helperText={traceDaysError ?? '0 keeps everything. Otherwise 7 to 3650. Older traces are deleted daily; traces of generation runs are kept.'}
          inputProps={{ min: 0, max: 3650, step: 1 }}
          sx={{ width: { xs: '100%', sm: 360 } }}
        />
      </Box>

      <Box component="section" aria-labelledby="semantic-model-llm-heading" sx={{ mt: 4 }}>
        <Typography variant="h6" component="h2" id="semantic-model-llm-heading" gutterBottom>
          Model calls
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          The limits of one call to the AI model.
        </Typography>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <TextField
            label="Model call time limit (s)"
            type="number"
            value={callTimeout}
            onChange={(e) => setCallTimeout(e.target.value)}
            disabled={disabled}
            error={timeoutError !== null}
            helperText={timeoutError ?? 'For suggestions and drafts, not for generation runs (0 = no limit, else 10 to 1800). The whole request is stopped after 50 seconds in any case.'}
            inputProps={{ min: 0, max: 1800, step: 1 }}
            sx={{ width: { xs: '100%', sm: 360 } }}
          />
          <TextField
            label="Maximum output tokens per model call"
            type="number"
            value={maxTokens}
            onChange={(e) => setMaxTokens(e.target.value)}
            disabled={disabled}
            error={maxTokensError !== null}
            helperText={maxTokensError ?? 'For generation, suggestions and drafts. A call stops writing here; reasoning counts too (0 = no limit, else 1,000 to 128,000)'}
            inputProps={{ min: 0, max: 128000, step: 1 }}
            sx={{ width: { xs: '100%', sm: 360 } }}
          />
        </Box>
      </Box>

      <Box sx={{ mt: 3 }}>
        <Button variant="contained" onClick={() => void handleSave()} disabled={disabled || !(profilingChanged || evidenceChanged || domainsChanged || crossChanged || tracesChanged || llmChanged || contextChanged) || invalid || saving} sx={{ minHeight: 44 }}>
          {saving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
    {onSaveQueryDatasets && <QueryDatasetsSection value={queryDatasets} onSave={onSaveQueryDatasets} disabled={disabled} />}
    </>
  );
}

export const QUERY_DATASETS_DEFAULTS: SemanticModelQueryDatasetsSettings = { enabled: true, maxQueryLength: 20000, testRowLimit: 50, testTimeoutSeconds: 30, ai: { enabled: true } };
export const QUERY_DATASETS_RANGES = {
  maxQueryLength: { min: 1000, max: 100000 },
  testRowLimit: { min: 1, max: 200 },
  testTimeoutSeconds: { min: 5, max: 300 },
} as const;
type QueryNumber = keyof typeof QUERY_DATASETS_RANGES;

/** The error for one number of the card, or null when it is a whole number in range. */
export function queryDatasetsError(key: QueryNumber, text: string): string | null {
  const { min, max } = QUERY_DATASETS_RANGES[key];
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? null : `A whole number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}`;
}

const QUERY_NUMBERS: { key: QueryNumber; label: string; help: string }[] = [
  { key: 'maxQueryLength', label: 'Longest query, in characters', help: 'A longer query is refused before it is read' },
  { key: 'testRowLimit', label: 'Rows a test shows', help: 'The first rows of the result, shown to the person who tests' },
  { key: 'testTimeoutSeconds', label: 'Seconds a test may take', help: 'A test that takes longer is stopped and reported as not finished. While a person waits, never more than 45' },
];

/** The "Datasets from a query" card: `semanticModel.queryDatasets` (QDS.2, #668). */
function QueryDatasetsSection({ value, onSave, disabled }: { value: SemanticModelSystemSettings['queryDatasets']; onSave: (v: SemanticModelQueryDatasetsSettings) => Promise<void>; disabled?: boolean }) {
  const current: SemanticModelQueryDatasetsSettings = { ...QUERY_DATASETS_DEFAULTS, ...value, ai: { enabled: value?.ai?.enabled ?? QUERY_DATASETS_DEFAULTS.ai.enabled } };
  const [enabled, setEnabled] = useState(current.enabled);
  const [ai, setAi] = useState(current.ai.enabled);
  const [numbers, setNumbers] = useState<Record<QueryNumber, string>>({ maxQueryLength: String(current.maxQueryLength), testRowLimit: String(current.testRowLimit), testTimeoutSeconds: String(current.testTimeoutSeconds) });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEnabled(current.enabled);
    setAi(current.ai.enabled);
    setNumbers({ maxQueryLength: String(current.maxQueryLength), testRowLimit: String(current.testRowLimit), testTimeoutSeconds: String(current.testTimeoutSeconds) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const invalid = QUERY_NUMBERS.some(({ key }) => queryDatasetsError(key, numbers[key]) !== null);
  const hasChanges = enabled !== current.enabled || ai !== current.ai.enabled || QUERY_NUMBERS.some(({ key }) => Number(numbers[key]) !== current[key]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({ enabled, maxQueryLength: Number(numbers.maxQueryLength), testRowLimit: Number(numbers.testRowLimit), testTimeoutSeconds: Number(numbers.testTimeoutSeconds), ai: { enabled: ai } });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box component="section" aria-labelledby="semantic-model-query-datasets-heading" sx={{ mt: 5 }}>
      <Typography variant="h6" component="h2" id="semantic-model-query-datasets-heading" gutterBottom>
        Tables from a query
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        A table of the semantic model can read one read-only SELECT in place of a table of the database. Knecta refuses anything that is not one SELECT, and runs it in a read-only session.
      </Typography>

      <FormControlLabel
        control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} inputProps={{ 'aria-describedby': 'semantic-model-query-datasets-help' }} />}
        label="Allow tables from a query"
        sx={{ minHeight: 44 }}
      />
      <FormHelperText id="semantic-model-query-datasets-help" sx={{ mt: 0, ml: 0 }}>
        Off: nobody can add or test one. Tables that already read a query stay in their models.
      </FormHelperText>

      <FormControlLabel
        control={<Switch checked={ai} onChange={(e) => setAi(e.target.checked)} disabled={disabled || !enabled} inputProps={{ 'aria-describedby': 'semantic-model-query-ai-help' }} />}
        label="Ask AI to draft the query"
        sx={{ minHeight: 44, mt: 2 }}
      />
      <FormHelperText id="semantic-model-query-ai-help" sx={{ mt: 0, ml: 0 }}>
        The AI sees table and column names, never the data. Costs one model call per request.
      </FormHelperText>

      <Box sx={{ mt: 3, display: 'flex', flexDirection: 'column', gap: 3 }}>
        {QUERY_NUMBERS.map(({ key, label, help }) => {
          const error = queryDatasetsError(key, numbers[key]);
          return (
            <TextField
              key={key}
              label={label}
              type="number"
              value={numbers[key]}
              onChange={(e) => setNumbers((c) => ({ ...c, [key]: e.target.value }))}
              disabled={disabled}
              error={error !== null}
              helperText={error ?? help}
              inputProps={{ ...QUERY_DATASETS_RANGES[key], step: 1 }}
              sx={{ width: { xs: '100%', sm: 280 } }}
            />
          );
        })}
      </Box>

      <Box sx={{ mt: 3 }}>
        <Button variant="contained" onClick={() => void handleSave()} disabled={disabled || !hasChanges || invalid || saving} sx={{ minHeight: 44 }}>
          {saving ? 'Saving...' : 'Save query settings'}
        </Button>
      </Box>
    </Box>
  );
}
