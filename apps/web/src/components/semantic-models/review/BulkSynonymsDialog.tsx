/**
 * SMS.4 (#463) "Suggest synonyms" for many fields at once (mock 06b of
 * `docs/ux/mocks/semantic-model-suggestions/`).
 *
 * Suggesting is a background job (#827): `jobs` (`useSynonymJob`, held by the
 * tab) follows it, so closing the dialog leaves it running. Opening the dialog
 * shows the job that runs, or the suggestions that still wait, and only asks
 * `POST /suggestions/synonyms` when there is neither: for every field with no
 * synonym (at most 200; the API batches them per dataset). While it runs, the
 * dialog shows its steps; one that failed or was stopped still shows the
 * suggestions of the batches that were answered.
 *
 * The suggestions are grouped by dataset, one row per field: its current
 * synonyms and each suggestion as a tick box, tagged Grounded or Creative
 * (copper), with its reason as the box's description. A suggestion another
 * dataset or field already uses is disabled with "Used by <name>". Grounded
 * suggestions start ticked unless the field got synonyms meanwhile, creative
 * ones start unticked (the reviewer opts in); switching Grounded/Creative or
 * the context asks again and keeps what was ticked.
 *
 * Nothing is written until "Save N synonyms": one `elements/bulk` request
 * with action `add_synonyms` and `If-Match`. A stale version shows the
 * standard sentence with Reload; 429 says how long to wait. A request that
 * failed keeps the suggestions that were there.
 *
 * `contextControl` is rendered next to the mode switch (the Datasets tab puts
 * the SMS.3 Context button there); `context`, when defined, overrides the
 * saved generation context for the request, and a change asks again.
 *
 * Phone (below `sm`): a full-screen dialog, rows stacked, 44 px targets.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  IconButton,
  InputLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Select,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  AutoAwesome as CreativeIcon,
  Close as CloseIcon,
  InfoOutlined as InfoIcon,
  NearMe as GroundedIcon,
} from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';
import {
  isStaleVersion,
  STALE_VERSION_MESSAGE,
  writeErrorMessage,
} from '../../../services/semanticModelElements';
import {
  addSynonyms,
  retryAfterSeconds,
  type AddSynonymsResult,
  type BulkSkipReason,
  type BulkSynonymItem,
  type BulkSynonymSuggestion,
  type BulkSynonymsJob,
  type SuggestionMode,
} from '../../../services/semanticModelBulkSynonyms';
import { contextSizeMessage } from '../../../services/semanticModelSuggestions';
import { gotNoAnswer } from '../../../services/http';
import { fieldValues, findField } from './datasetDocument';
import { CodeText } from './ReviewParts';
import { SynonymBudgetStopCard, SynonymJobCard } from './SynonymJobCard';
import { endedEarlyText, failedWithNothing, fieldTotal, isWorthShowing, plural, stoppedAtBudget } from './synonymJob';
import type { SynonymJobs } from './useSynonymJob';
import { kindWord } from '../../shell/flowText';

const num = (n: number) => n.toLocaleString('en-US');

/** Synonyms one field can take in one save (the API's per-item cap). */
const MAX_PER_FIELD = 10;
const ALL = '__all__';
/** Read by assistive technology, not drawn. */
const SR_ONLY = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/** Plain words for a field the API skipped. */
const SKIP_REASONS: Record<BulkSkipReason, string> = {
  not_found: 'It is no longer in the model.',
  not_a_field: 'It is not a field.',
  not_in_model: 'It was rejected or removed from the model.',
  dataset_not_found: 'Its table is no longer in the model.',
  llm_error: 'The AI model did not answer for this batch. Try again later.',
  llm_timeout: 'The AI model took too long for this batch. Try again later.',
  invalid_response: 'The AI model answered in a form Knecta could not read. Try again.',
};

const GONE = 'It was renamed, rejected or removed after the suggestions were made.';

const choiceKey = (elementId: string, text: string) => `${elementId}\u0000${text}`;

export interface BulkSynonymsDialogProps {
  open: boolean;
  modelId: string;
  modelVersion: number;
  /** The model's Ossie document: labels and current synonyms of each field. */
  document: Record<string, unknown> | null;
  /** This person's bulk synonym job on the model. */
  jobs: SynonymJobs;
  /** Fields with no synonym, for the title before the answer comes. */
  fieldCount?: number;
  /** Only these datasets; every dataset when absent. */
  datasets?: string[];
  /** Rendered next to the Grounded/Creative switch (the Context button). */
  contextControl?: ReactNode;
  /** Overrides the saved generation context for the request when defined ("" = none). */
  context?: string;
  /** Changing it asks for suggestions again (the same context applied twice). */
  refreshKey?: number;
  onClose: () => void;
  onSaved: (result: AddSynonymsResult) => void;
  /** Load the latest model (after a stale-version answer). */
  onReload: () => void;
}

type LoadError = { message: string; retry: () => void } | null;

function askErrorText(err: unknown): string {
  const wait = retryAfterSeconds(err);
  if (wait !== null) return `Too many suggestion requests. Try again in ${plural(wait, 'second', 'seconds')}.`;
  return contextSizeMessage(err) ?? (err instanceof Error ? err.message : 'Suggestions could not be loaded');
}

export function BulkSynonymsDialog({
  open,
  modelId,
  modelVersion,
  document,
  jobs,
  fieldCount,
  datasets,
  contextControl,
  context,
  refreshKey = 0,
  onClose,
  onSaved,
  onReload,
}: BulkSynonymsDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const reasonId = useId();
  /** The mode being asked for; a job that is shown has its own. */
  const [wanted, setWanted] = useState<SuggestionMode>('grounded');
  /** The latest job is being looked for, or a new one asked for. */
  const [waiting, setWaiting] = useState(true);
  /** The job this dialog shows: not one that was saved from before. */
  const [shownId, setShownId] = useState<string | null>(null);
  /** The job was running before this request. */
  const [joined, setJoined] = useState(false);
  const [loadError, setLoadError] = useState<LoadError>(null);
  /** What the reviewer ticked or unticked, kept when asking again. */
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [filter, setFilter] = useState<string>(ALL);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ message: string; stale: boolean } | null>(null);

  const job = shownId !== null && jobs.job?.jobId === shownId ? jobs.job : null;
  const running = !waiting && job !== null && jobs.live;
  const failedEmpty = job !== null && failedWithNothing(job);
  /** Its card says why it ended and has the retry. */
  const budgetStop = !waiting && !running && job !== null && stoppedAtBudget(job);
  const result = waiting || running || failedEmpty ? null : (job?.result ?? null);
  const mode = waiting || !job ? wanted : job.mode;

  const turn = useRef(0);
  // What a request reads when it is sent
  const latest = useRef({ jobs, document, datasets, context, mode });
  latest.current = { jobs, document, datasets, context, mode };

  /**
   * Asks for suggestions. With `shows`, the latest job is read first, and
   * nothing is asked when `shows` accepts it.
   */
  const request = useCallback(async (nextMode: SuggestionMode, shows?: (found: BulkSynonymsJob) => boolean): Promise<void> => {
    const mine = ++turn.current;
    let before = latest.current.jobs.job?.jobId ?? null;
    let asked = false;
    setWanted(nextMode);
    setWaiting(true);
    setLoadError(null);
    setSaveError(null);
    try {
      let next: { jobId: string; joined: boolean } | null = null;
      if (shows) {
        const found = await latest.current.jobs.refresh();
        // Closed meanwhile: do not spend tokens
        if (mine !== turn.current) return;
        if (found && shows(found)) next = { jobId: found.jobId, joined: false };
        before = found?.jobId ?? null;
      }
      if (!next) {
        asked = true;
        const { jobs: following, datasets: scope, context: override } = latest.current;
        next = await following.start({ mode: nextMode, ...(scope ? { datasets: scope } : {}), ...(override !== undefined ? { context: override } : {}) });
        if (mine !== turn.current) return;
      }
      setShownId(next.jobId);
      setJoined(next.joined);
      setFilter(ALL);
    } catch (err) {
      if (mine !== turn.current) return;
      // A request that got no answer may have started a job: look for it before asking again
      const again = !asked ? shows : gotNoAnswer(err) ? (found: BulkSynonymsJob) => found.jobId !== before : undefined;
      setLoadError({ message: askErrorText(err), retry: () => void request(nextMode, again) });
    }
    setWaiting(false);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    setShownId(null);
    setJoined(false);
    setChoices(new Map());
    void request('grounded', (found) => isWorthShowing(found, latest.current.document, latest.current.jobs.isSaved(found.jobId)));
    return () => {
      turn.current += 1;
    };
  }, [open, modelId, request]);

  /** The context of the last request: another one asks again. */
  const askedWith = useRef({ context, refreshKey });
  useEffect(() => {
    const { context: was, refreshKey: key } = askedWith.current;
    askedWith.current = { context, refreshKey };
    if (open && (was !== context || key !== refreshKey)) void request(latest.current.mode);
  }, [open, context, refreshKey, request]);

  const toggle = (key: string, on: boolean) => setChoices((cur) => new Map(cur).set(key, on));

  const setMany = (some: BulkSynonymItem[], on: boolean) =>
    setChoices((cur) => {
      const next = new Map(cur);
      for (const item of some) for (const s of item.suggestions) if (!s.conflict) next.set(choiceKey(item.elementId, s.text), on);
      return next;
    });

  /** What the model says about each field now; the suggestions can be hours old. */
  const fields = useMemo(() => {
    const map = new Map<string, ReturnType<typeof fieldValues> | null>();
    for (const item of result?.items ?? []) {
      const field = findField(document, `${item.dataset}.${item.field}`);
      map.set(item.elementId, field ? fieldValues(field) : null);
    }
    return map;
  }, [result, document]);
  // One field that is gone would refuse the whole save
  const items = useMemo(() => (result?.items ?? []).filter((i) => document === null || fields.get(i.elementId)), [result, document, fields]);
  const isTicked = useCallback(
    (item: BulkSynonymItem, s: BulkSynonymSuggestion) =>
      !s.conflict && (choices.get(choiceKey(item.elementId, s.text)) ?? (s.kind === 'grounded' && !fields.get(item.elementId)?.synonyms.length)),
    [choices, fields],
  );
  const datasetNames = useMemo(() => [...new Set(items.map((i) => i.dataset))], [items]);
  const visible = useMemo(
    () => (filter === ALL ? items : items.filter((i) => i.dataset === filter)),
    [items, filter]
  );
  const groups = useMemo(() => {
    const map = new Map<string, BulkSynonymItem[]>();
    for (const item of visible) map.set(item.dataset, [...(map.get(item.dataset) ?? []), item]);
    return [...map.entries()];
  }, [visible]);

  const stats = useMemo(() => {
    let suggested = 0;
    let creative = 0;
    let empty = 0;
    for (const item of items) {
      suggested += item.suggestions.length;
      creative += item.suggestions.filter((s) => s.kind === 'creative').length;
      if (item.suggestions.length === 0) empty += 1;
    }
    return { suggested, creative, empty };
  }, [items]);

  const toSave = useMemo(() => {
    const out: { elementId: string; synonyms: string[] }[] = [];
    for (const item of items) {
      const synonyms = item.suggestions.filter((s) => isTicked(item, s)).map((s) => s.text);
      if (synonyms.length > 0)
        out.push({ elementId: item.elementId, synonyms: synonyms.slice(0, MAX_PER_FIELD) });
    }
    return out;
  }, [items, isTicked]);
  const selectedCount = toSave.reduce((n, i) => n + i.synonyms.length, 0);

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await addSynonyms(modelId, toSave, modelVersion);
      jobs.remember(true);
      onSaved(saved);
    } catch (err) {
      setSaveError({ message: writeErrorMessage(err), stale: isStaleVersion(err) });
    } finally {
      setSaving(false);
    }
  };

  const close = () => {
    if (saving) return;
    // The person has read why; the banner need not repeat it
    if (failedEmpty) jobs.remember(false);
    onClose();
  };

  const total = result?.fieldCount ?? (running ? fieldTotal(job.progress) : null) ?? fieldCount;
  const title =
    total !== undefined
      ? `Suggest synonyms for ${plural(total, 'field', 'fields')}`
      : 'Suggest synonyms';
  const busy = waiting || saving;

  // ------------------------------------------------------------------ parts

  const header = (
    <Box
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 1.5,
        justifyContent: 'space-between',
      }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }}>
        <ToggleButtonGroup
          exclusive
          size="small"
          value={mode}
          onChange={(_e, v: SuggestionMode | null) => v && void request(v)}
          aria-label="Kind of suggestions"
          disabled={busy}
        >
          <ToggleButton value="grounded" sx={{ minHeight: 44, px: 2, gap: 0.75, textTransform: 'none' }}>
            <GroundedIcon fontSize="small" aria-hidden /> Grounded
          </ToggleButton>
          <ToggleButton
            value="creative"
            sx={{ minHeight: 44, px: 2, gap: 0.75, textTransform: 'none', '&.Mui-selected': { color: 'secondary.main' } }}
          >
            <CreativeIcon fontSize="small" aria-hidden /> Creative
          </ToggleButton>
        </ToggleButtonGroup>
        {contextControl}
        {result && !loadError && !budgetStop && (
          <Button onClick={() => void request(mode)} disabled={busy} sx={{ minHeight: 44 }}>
            Ask again
          </Button>
        )}
      </Box>
      {result && items.length > 0 && (
        <Box
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 1,
            width: { xs: '100%', sm: 'auto' },
          }}
        >
          {datasetNames.length > 1 && (
            <FormControl
              size="small"
              sx={{ minWidth: 160, flex: { xs: '1 1 100%', sm: '0 0 auto' } }}
            >
              <InputLabel id={`${titleId}-ds`}>Table</InputLabel>
              <Select
                labelId={`${titleId}-ds`}
                label="Table"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                sx={{ minHeight: 44 }}
              >
                <MenuItem value={ALL}>All tables</MenuItem>
                {datasetNames.map((d) => (
                  <MenuItem key={d} value={d}>
                    {d}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          )}
          <Button onClick={() => setMany(visible, true)} disabled={busy} sx={{ minHeight: 44 }}>
            Select all
          </Button>
          <Button onClick={() => setMany(visible, false)} disabled={busy} sx={{ minHeight: 44 }}>
            Select none
          </Button>
        </Box>
      )}
    </Box>
  );

  const fieldRow = (item: BulkSynonymItem) => {
    const values = fields.get(item.elementId);
    const usable = item.suggestions.filter((s) => !s.conflict);
    return (
      <Box
        key={item.elementId}
        component="li"
        role="group"
        aria-label={`${item.dataset}.${item.field}`}
        sx={{
          display: 'grid',
          gridTemplateColumns: {
            xs: '1fr',
            md: 'minmax(0, 1.3fr) minmax(0, 0.8fr) minmax(0, 3fr) 120px',
          },
          gap: { xs: 1, md: 2 },
          alignItems: 'start',
          px: 2,
          py: 1.5,
          '&:not(:last-of-type)': { borderBottom: 1, borderColor: 'divider' },
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <CodeText>{`${item.dataset}.${item.field}`}</CodeText>
          {values?.label && (
            <Typography variant="body2" color="text.secondary">
              {values.label}
            </Typography>
          )}
        </Box>
        <Box
          sx={{ minWidth: 0, display: 'flex', flexWrap: 'wrap', gap: 0.5, alignItems: 'center' }}
        >
          {isPhone && (
            <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
              Current:
            </Typography>
          )}
          {values && values.synonyms.length > 0 ? (
            values.synonyms.map((s) => <Chip key={s} size="small" variant="outlined" label={s} />)
          ) : (
            <Typography variant="body2" color="text.secondary">
              None
            </Typography>
          )}
        </Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, minWidth: 0 }}>
          {item.suggestions.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No suggestion for this field.
            </Typography>
          ) : (
            item.suggestions.map((s, i) => {
              const key = choiceKey(item.elementId, s.text);
              const checked = isTicked(item, s);
              const descId = `${reasonId}-${item.elementId}-${i}`;
              return (
                <Box
                  key={key}
                  sx={{ position: 'relative', display: 'inline-flex', maxWidth: '100%' }}
                >
                  <Tooltip describeChild title={s.conflict ? '' : s.reason} placement="top">
                    <Box
                      component="label"
                      sx={{
                        position: 'relative',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.5,
                        minHeight: 44,
                        pr: 1.5,
                        border: 1,
                        borderRadius: 999,
                        borderColor: s.conflict
                          ? 'divider'
                          : s.kind === 'creative'
                            ? 'secondary.main'
                            : checked
                              ? 'primary.main'
                              : 'divider',
                        bgcolor: checked ? 'action.selected' : 'transparent',
                        color: s.conflict ? 'text.disabled' : 'text.primary',
                        cursor: s.conflict || busy ? 'default' : 'pointer',
                        maxWidth: '100%',
                      }}
                    >
                      <Checkbox
                        size="small"
                        checked={checked}
                        disabled={!!s.conflict || busy}
                        onChange={(e) => toggle(key, e.target.checked)}
                        inputProps={{ 'aria-describedby': descId }}
                        sx={{ width: 40, height: 40 }}
                      />
                      <Typography
                        variant="body2"
                        component="span"
                        sx={{ overflowWrap: 'anywhere' }}
                      >
                        {s.text}
                      </Typography>
                      {s.kind === 'creative' && (
                        <Chip
                          size="small"
                          color="secondary"
                          variant="outlined"
                          icon={<CreativeIcon aria-hidden />}
                          label="Creative"
                          sx={{ ml: 0.5, height: 22, '& .MuiChip-label': { px: 0.75 } }}
                        />
                      )}
                      {s.kind === 'grounded' && (
                        <Box component="span" sx={SR_ONLY}>
                          Grounded
                        </Box>
                      )}
                      {s.conflict && (
                        <Typography
                          variant="caption"
                          component="span"
                          color="text.secondary"
                          sx={{ ml: 0.5 }}
                        >
                          Used by {s.conflict.name}
                        </Typography>
                      )}
                    </Box>
                  </Tooltip>
                  <Box component="span" id={descId} sx={SR_ONLY}>
                    {s.conflict
                      ? `Already used by the ${kindWord(s.conflict.kind)} ${s.conflict.name}`
                      : s.reason}
                  </Box>
                </Box>
              );
            })
          )}
        </Box>
        {usable.length > 0 ? (
          <Box sx={{ display: 'flex', gap: 0.5, justifySelf: { xs: 'start', md: 'end' } }}>
            <Button
              size="small"
              onClick={() => setMany([item], true)}
              disabled={busy}
              aria-label={`Select all for ${item.dataset}.${item.field}`}
              sx={{ minHeight: 44, minWidth: 44 }}
            >
              All
            </Button>
            <Button
              size="small"
              onClick={() => setMany([item], false)}
              disabled={busy}
              aria-label={`Select none for ${item.dataset}.${item.field}`}
              sx={{ minHeight: 44, minWidth: 44 }}
            >
              None
            </Button>
          </Box>
        ) : (
          <Box />
        )}
      </Box>
    );
  };

  const loadingBody = (
    <Box role="status" sx={{ py: 4, textAlign: 'center' }}>
      <LinearProgress aria-label="Preparing the suggestions" sx={{ mb: 2 }} />
      <Typography variant="body1">One moment…</Typography>
    </Box>
  );

  const skipped = [
    ...(result?.skipped ?? []).map((s) => ({ ...s, text: SKIP_REASONS[s.reason] ?? 'It could not be covered.' })),
    ...(result?.items ?? []).filter((i) => !items.includes(i)).map((i) => ({ ...i, text: GONE })),
  ];
  const endedEarly = job && !running && !waiting ? endedEarlyText(job) : null;

  const resultsBody = result && (
    <>
      {result.truncated && (
        <Alert severity="info" sx={{ mb: 2 }}>
          Showing the first {num(result.fieldCount)} fields without synonyms. Save these, then
          suggest again for the rest.
        </Alert>
      )}
      {items.length === 0 && skipped.length === 0 && !endedEarly && (
        <Typography variant="body1" color="text.secondary" sx={{ py: 2 }}>
          Every field already has synonyms. Nothing to suggest.
        </Typography>
      )}
      {groups.map(([dataset, rows]) => (
        <Paper
          key={dataset}
          variant="outlined"
          component="section"
          aria-label={`Table ${dataset}`}
          sx={{ mb: 2, overflow: 'hidden' }}
        >
          <Box
            sx={{
              px: 2,
              py: 1,
              bgcolor: 'action.hover',
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              borderBottom: 1,
              borderColor: 'divider',
            }}
          >
            <Typography variant="subtitle2" component="h3" sx={{ fontFamily: 'monospace' }}>
              {dataset}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {plural(rows.length, 'field', 'fields')}
            </Typography>
          </Box>
          {!isPhone && (
            <Box
              aria-hidden
              sx={{
                display: { xs: 'none', md: 'grid' },
                gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 0.8fr) minmax(0, 3fr) 120px',
                gap: 2,
                px: 2,
                py: 0.75,
                borderBottom: 1,
                borderColor: 'divider',
              }}
            >
              {['Field', 'Current synonyms', 'Suggested synonyms', 'Row'].map((h) => (
                <Typography
                  key={h}
                  variant="caption"
                  color="text.secondary"
                  sx={{ fontWeight: 600 }}
                >
                  {h}
                </Typography>
              ))}
            </Box>
          )}
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {rows.map(fieldRow)}
          </Box>
        </Paper>
      ))}
      {skipped.length > 0 && (
        <Box component="section" aria-label="Fields not covered" sx={{ mt: 1 }}>
          <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>
            Not covered ({num(skipped.length)})
          </Typography>
          <Box component="ul" sx={{ m: 0, pl: 3 }}>
            {skipped.map((s, i) => (
              <Typography
                key={`${s.elementId ?? ''}-${s.dataset}-${s.field ?? ''}-${i}`}
                component="li"
                variant="body2"
                color="text.secondary"
              >
                <CodeText>{[s.dataset, s.field].filter(Boolean).join('.') || 'A field'}</CodeText>:{' '}
                {s.text}
              </Typography>
            ))}
          </Box>
        </Box>
      )}
    </>
  );

  const retryAlert = (severity: 'error' | 'warning' | 'info', message: string, retry?: () => void) => (
    <Alert
      severity={severity}
      role={severity === 'error' ? 'alert' : 'status'}
      sx={{ mb: 2, overflowWrap: 'anywhere' }}
      action={
        retry && (
          <Button color="inherit" size="small" onClick={retry} sx={{ minHeight: 44 }}>
            Retry
          </Button>
        )
      }
    >
      {message}
    </Alert>
  );

  return (
    <Dialog
      open={open}
      onClose={close}
      fullWidth
      maxWidth={result ? 'lg' : 'md'}
      fullScreen={isPhone}
      aria-labelledby={titleId}
    >
      <DialogTitle id={titleId} sx={{ pr: 7, overflowWrap: 'anywhere' }}>
        {title}
        {result && (
          <Typography
            variant="body2"
            color="text.secondary"
            component="span"
            sx={{ display: 'block', mt: 0.5 }}
            aria-live="polite"
          >
            {num(stats.suggested)} suggested ·{' '}
            <Box component="strong" sx={{ color: 'text.primary' }}>
              {num(selectedCount)} selected
            </Box>{' '}
            · {num(stats.creative)} creative · {plural(stats.empty, 'field', 'fields')} with no
            suggestion
          </Typography>
        )}
      </DialogTitle>
      {!running && (
        <IconButton
          aria-label="Close"
          onClick={close}
          disabled={saving}
          sx={{ position: 'absolute', right: 8, top: 8, width: 44, height: 44 }}
        >
          <CloseIcon />
        </IconButton>
      )}
      <DialogContent dividers>
        {running ? (
          <>
            {joined && (
              <Alert severity="info" sx={{ mb: 2 }}>
                Suggestions you asked for before are still being made, so this window shows those. You can ask again when they are ready.
              </Alert>
            )}
            <SynonymJobCard job={job} jobs={jobs} onClose={close} />
          </>
        ) : (
          <>
            <Box sx={{ mb: 2 }}>{header}</Box>
            {loadError && retryAlert('error', loadError.message, loadError.retry)}
            {!loadError && budgetStop && <SynonymBudgetStopCard job={job} onRetry={() => void request(mode)} />}
            {!loadError && !budgetStop && endedEarly && (failedEmpty ? retryAlert('error', endedEarly, () => void request(mode)) : retryAlert(job?.progress.status === 'failed' ? 'warning' : 'info', endedEarly))}
            {!loadError && !waiting && !job && retryAlert('info', 'These suggestions are no longer kept. Ask again for new ones.', () => void request(wanted))}
            {waiting ? loadingBody : resultsBody}
          </>
        )}
        {saveError && (
          <Alert
            severity={saveError.stale ? 'warning' : 'error'}
            role="alert"
            sx={{ mt: 2 }}
            action={
              saveError.stale ? (
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => {
                    onClose();
                    onReload();
                  }}
                  sx={{ minHeight: 44 }}
                >
                  Reload
                </Button>
              ) : undefined
            }
          >
            {saveError.stale ? STALE_VERSION_MESSAGE : saveError.message}
          </Alert>
        )}
      </DialogContent>
      {!running && (
        <DialogActions
          sx={{
            px: 3,
            py: 2,
            flexDirection: { xs: 'column', sm: 'row' },
            alignItems: { xs: 'stretch', sm: 'center' },
            gap: 1,
            '& > :not(style) ~ :not(style)': { ml: { xs: 0, sm: 1 } },
          }}
        >
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flex: 1, mr: { sm: 2 } }}>
            <InfoIcon fontSize="small" color="info" aria-hidden sx={{ mt: 0.25 }} />
            <Typography variant="body2" color="text.secondary">
              Nothing is saved until you save.{result && ' You can close this window: the suggestions wait here for 24 hours.'} Saved synonyms are added to each field and marked as
              edited by you, so a regeneration keeps them. Review status does not change.
            </Typography>
          </Box>
          <Box sx={{ display: 'flex', flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1 }}>
            <Button
              onClick={close}
              disabled={saving}
              sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
            >
              Cancel
            </Button>
            <Button
              variant="contained"
              onClick={() => void save()}
              disabled={busy || selectedCount === 0 || !!saveError?.stale}
              startIcon={
                saving ? <CircularProgress size={16} color="inherit" aria-hidden /> : undefined
              }
              sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
            >
              {`Save ${plural(selectedCount, 'synonym', 'synonyms')}`}
            </Button>
          </Box>
        </DialogActions>
      )}
    </Dialog>
  );
}
