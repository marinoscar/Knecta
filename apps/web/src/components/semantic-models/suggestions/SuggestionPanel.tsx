/**
 * AI suggestions for one dataset or field (SMS.3, mocks 01, 02, 03 and 07).
 *
 * Opened by a "Suggest" button next to Synonyms or Description, it asks
 * `POST /semantic-models/:id/elements/:elementId/suggestions` at once and
 * again when the Grounded/Creative switch or the context changes.
 *
 * - Synonyms: one checkbox each, with a Grounded or Creative (copper) tag and
 *   the reason. A synonym another element uses is shown disabled ("Used by
 *   …"). "Add selected" puts the ticked ones in the form.
 * - Description: three cards; choose one, edit it, "Use this description"
 *   puts it in the form.
 *
 * Nothing is saved here: the form's own Save writes the model. The small
 * Context button opens the generation context for this request; a copper dot
 * shows an override. On a phone (below `sm`) the panel is a bottom sheet.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Drawer,
  IconButton,
  Paper,
  Radio,
  Skeleton,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import {
  AutoAwesome as CreativeIcon,
  Close as CloseIcon,
  Edit as EditIcon,
  Navigation as GroundedIcon,
  Refresh as AgainIcon,
} from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';
import {
  requestSuggestions,
  retryAfterSeconds,
  suggestionErrorMessage,
  type Suggestion,
  type SuggestionMode,
  type SuggestionTarget,
} from '../../../services/semanticModelSuggestions';
import { ContextButton } from '../context/ContextButton';
import { GenerationContextDialog } from '../context/GenerationContextDialog';
import { useModelContextInfo } from '../context/modelContextInfo';

/** Longest description the form keeps from a suggestion (the API cuts at 2,000). */
const MAX_DESCRIPTION = 2000;

export interface SuggestionPanelProps {
  modelId: string;
  elementId: string;
  /** `orders` or `orders.net_amt`, for the headings. */
  elementKey: string;
  target: SuggestionTarget;
  /** Synonyms already in the form: a suggestion equal to one is not offered again. */
  formSynonyms?: string[];
  /** The description in the form, shown above the alternatives. */
  currentDescription?: string;
  onAddSynonyms?: (synonyms: string[]) => void;
  onUseDescription?: (text: string) => void;
  onClose: () => void;
}

const synonymKey = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');

function KindTag({ kind }: { kind: SuggestionMode }) {
  return kind === 'creative' ? (
    <Chip size="small" color="secondary" variant="outlined" icon={<CreativeIcon aria-hidden />} label="Creative" sx={{ height: 22, fontSize: 12 }} />
  ) : (
    <Chip size="small" color="primary" variant="outlined" label="Grounded" sx={{ height: 22, fontSize: 12 }} />
  );
}

export function SuggestionPanel({
  modelId,
  elementId,
  elementKey,
  target,
  formSynonyms = [],
  currentDescription = '',
  onAddSynonyms,
  onUseDescription,
  onClose,
}: SuggestionPanelProps) {
  const { isPhone } = useBreakpoint();
  const info = useModelContextInfo();
  const [mode, setMode] = useState<SuggestionMode>('grounded');
  const [override, setOverride] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rateLimited, setRateLimited] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [chosen, setChosen] = useState(0);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [contextOpen, setContextOpen] = useState(false);
  const seq = useRef(0);

  const ask = useCallback(
    async (m: SuggestionMode, ctx: string | null) => {
      const mine = ++seq.current;
      setLoading(true);
      setError(null);
      setRateLimited(false);
      try {
        const res = await requestSuggestions(modelId, elementId, { target, mode: m, ...(ctx !== null ? { context: ctx } : {}) });
        if (mine !== seq.current) return;
        setSuggestions(res.suggestions);
        setChecked([]);
        setChosen(0);
        setEdits({});
      } catch (err) {
        if (mine !== seq.current) return;
        setError(suggestionErrorMessage(err));
        setRateLimited(retryAfterSeconds(err) !== null || (err as { status?: number })?.status === 429);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [modelId, elementId, target],
  );

  useEffect(() => {
    void ask(mode, override);
    // Asked once on open and when the mode or the context changes
  }, [mode, override, elementId, target]);

  const inForm = useMemo(() => new Set(formSynonyms.map(synonymKey)), [formSynonyms]);
  const title = target === 'synonyms' ? 'Suggested synonyms' : 'Suggested descriptions';
  const count = suggestions?.length ?? 0;

  const selectable = (s: Suggestion) => !s.conflict && !inForm.has(synonymKey(s.text));
  const toggle = (text: string) => setChecked((c) => (c.includes(text) ? c.filter((x) => x !== text) : [...c, text]));

  const descriptionText = (i: number) => edits[i] ?? suggestions?.[i]?.text ?? '';

  const header = (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <CreativeIcon color="secondary" aria-hidden />
      <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, flexGrow: 1 }}>
        {title}
      </Typography>
      {isPhone ? (
        <IconButton aria-label="Suggest again" onClick={() => void ask(mode, override)} disabled={loading} sx={{ width: 44, height: 44 }}>
          <AgainIcon />
        </IconButton>
      ) : (
        <Button size="small" startIcon={<AgainIcon />} onClick={() => void ask(mode, override)} disabled={loading} aria-label="Suggest again" sx={{ minHeight: 32, flexShrink: 0 }}>
          Again
        </Button>
      )}
      <IconButton aria-label={`Close ${title.toLowerCase()}`} onClick={onClose} sx={{ width: 44, height: 44 }}>
        <CloseIcon />
      </IconButton>
    </Box>
  );

  const controls = (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
      {isPhone && (
        <Typography variant="body2" color="text.secondary" sx={{ flexBasis: '100%', order: -1, display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box component="span" sx={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            For <code>{elementKey}</code>
            {suggestions ? ` · ${count} ${count === 1 ? 'suggestion' : 'suggestions'}` : ''}
          </Box>
          <ContextButton overridden={override !== null} onClick={() => setContextOpen(true)} />
        </Typography>
      )}
      <ToggleButtonGroup
        exclusive
        size="small"
        value={mode}
        onChange={(_e, v: SuggestionMode | null) => v && setMode(v)}
        aria-label="Kind of suggestions"
        fullWidth={isPhone}
        sx={{ flex: isPhone ? '1 1 100%' : undefined, '& .MuiToggleButton-root': { minHeight: isPhone ? 44 : 32, textTransform: 'none', gap: 0.5, px: 1 } }}
      >
        <ToggleButton value="grounded">
          <GroundedIcon fontSize="small" aria-hidden /> Grounded
        </ToggleButton>
        <ToggleButton value="creative" color="secondary">
          <CreativeIcon fontSize="small" aria-hidden /> Creative
        </ToggleButton>
      </ToggleButtonGroup>
      {!isPhone && (
        <Box sx={{ ml: 'auto' }}>
          <ContextButton overridden={override !== null} onClick={() => setContextOpen(true)} />
        </Box>
      )}
      <Typography variant="caption" color="text.secondary" sx={{ flexBasis: '100%' }}>
        {mode === 'creative'
          ? 'Creative also offers business words people may use; they are tagged.'
          : 'Grounded keeps to what the name, comments, profile, values and context support.'}
      </Typography>
    </Box>
  );

  const loadingRows = (
    <Stack spacing={1.5} role="status" aria-label="Loading suggestions">
      {[0, 1, 2].map((i) => (
        <Box key={i} sx={{ display: 'flex', gap: 1.5 }}>
          <Skeleton variant="rounded" width={24} height={24} />
          <Box sx={{ flexGrow: 1 }}>
            <Skeleton variant="rounded" width="45%" height={24} />
            <Skeleton variant="text" width="85%" />
          </Box>
        </Box>
      ))}
    </Stack>
  );

  const errorBanner = error && (
    <Alert
      severity={rateLimited ? 'warning' : 'error'}
      role="alert"
      action={
        <Button color="inherit" size="small" onClick={() => void ask(mode, override)}>
          Suggest again
        </Button>
      }
      sx={{ overflowWrap: 'anywhere' }}
    >
      {error}
    </Alert>
  );

  const synonymList = suggestions && (
    <Box component="ul" aria-label="Suggested synonyms" sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {suggestions.length === 0 && (
        <Typography component="li" variant="body2" color="text.secondary">
          No new synonyms to suggest. Try Creative, or add context.
        </Typography>
      )}
      {suggestions.map((s) => {
        const ok = selectable(s);
        const already = !s.conflict && inForm.has(synonymKey(s.text));
        const id = `suggestion-${synonymKey(s.text)}`;
        return (
          <Box component="li" key={s.text} sx={{ display: 'flex', gap: 1, py: 1, borderBottom: 1, borderColor: 'divider', '&:last-of-type': { borderBottom: 0 } }}>
            <Checkbox
              checked={ok && checked.includes(s.text)}
              disabled={!ok}
              indeterminate={!!s.conflict}
              onChange={() => toggle(s.text)}
              inputProps={{ 'aria-labelledby': id, 'aria-describedby': `${id}-reason` }}
              sx={{ width: 44, height: 44, mt: -0.75 }}
            />
            <Box sx={{ minWidth: 0, flexGrow: 1 }}>
              <Box
                id={id}
                sx={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 1,
                  border: 1,
                  borderRadius: 999,
                  px: 1.25,
                  py: 0.25,
                  borderColor: s.conflict ? 'divider' : s.kind === 'creative' ? 'secondary.main' : 'primary.main',
                  opacity: ok ? 1 : 0.6,
                }}
              >
                <Typography variant="body2" sx={{ textDecoration: s.conflict ? 'line-through' : undefined, overflowWrap: 'anywhere' }}>
                  {s.text}
                </Typography>
                {!s.conflict && <KindTag kind={s.kind} />}
              </Box>
              <Typography id={`${id}-reason`} variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                {s.conflict ? (
                  <>
                    Used by <code>{s.conflict.name}</code> as its {s.conflict.matchedOn}, so it is not offered.
                  </>
                ) : already ? (
                  'Already in the form.'
                ) : (
                  s.reason
                )}
              </Typography>
            </Box>
          </Box>
        );
      })}
    </Box>
  );

  const descriptionList = suggestions && (
    <Stack spacing={1.5}>
      <Box>
        <Typography variant="caption" color="text.secondary">
          Current description
        </Typography>
        <Typography variant="body2" sx={{ borderLeft: 3, borderColor: 'divider', pl: 1.5, mt: 0.5, overflowWrap: 'anywhere' }}>
          {currentDescription.trim() || 'None yet'}
        </Typography>
      </Box>
      {suggestions.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          No other description to suggest. Try Creative, or add context.
        </Typography>
      )}
      <Box role="radiogroup" aria-label="Suggested descriptions" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {suggestions.map((s, i) => {
          const selected = chosen === i;
          const edited = edits[i] !== undefined && edits[i] !== s.text;
          return (
            <Paper
              key={`${i}-${s.text}`}
              variant="outlined"
              onClick={() => setChosen(i)}
              sx={{
                p: 1.5,
                display: 'flex',
                gap: 1,
                cursor: 'pointer',
                borderColor: selected ? 'primary.main' : s.kind === 'creative' ? 'secondary.main' : 'divider',
                borderWidth: selected ? 2 : 1,
              }}
            >
              <Radio checked={selected} onChange={() => setChosen(i)} inputProps={{ 'aria-label': `Option ${i + 1}` }} sx={{ width: 44, height: 44, mt: -1, ml: -1 }} />
              <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                  <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
                    Option {i + 1}
                  </Typography>
                  <KindTag kind={s.kind} />
                </Box>
                {selected ? (
                  <TextField
                    multiline
                    fullWidth
                    minRows={2}
                    value={descriptionText(i)}
                    onChange={(e) => setEdits((cur) => ({ ...cur, [i]: e.target.value }))}
                    inputProps={{ 'aria-label': `Description option ${i + 1}`, maxLength: MAX_DESCRIPTION }}
                    helperText={`${descriptionText(i).length.toLocaleString('en-US')} / ${MAX_DESCRIPTION.toLocaleString('en-US')}`}
                    FormHelperTextProps={{ sx: { textAlign: 'right', mx: 0 } }}
                  />
                ) : (
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {descriptionText(i)}
                  </Typography>
                )}
                <Typography variant="caption" component="p" color={s.kind === 'creative' ? 'warning.main' : 'text.secondary'} sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                  {s.reason}
                </Typography>
                {edited && (
                  <Typography variant="caption" color="secondary" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, mt: 0.5 }}>
                    <EditIcon sx={{ fontSize: 14 }} aria-hidden /> Edited by you
                  </Typography>
                )}
              </Box>
            </Paper>
          );
        })}
      </Box>
    </Stack>
  );

  const selectedCount = checked.length;
  const canUseDescription = target === 'description' && !!suggestions && suggestions.length > 0 && descriptionText(chosen).trim() !== '';

  const footer = suggestions && suggestions.length > 0 && !loading && (
    <Box>
      <Box sx={{ display: 'flex', gap: 1, flexDirection: isPhone ? 'column' : 'row', '& .MuiButton-root': { minHeight: 44 } }}>
        {target === 'synonyms' ? (
          <Button
            variant="contained"
            fullWidth={isPhone}
            disabled={selectedCount === 0}
            onClick={() => {
              onAddSynonyms?.(checked);
              onClose();
            }}
          >
            Add selected ({selectedCount})
          </Button>
        ) : (
          <Button
            variant="contained"
            fullWidth={isPhone}
            disabled={!canUseDescription}
            onClick={() => {
              onUseDescription?.(descriptionText(chosen).trim());
              onClose();
            }}
          >
            Use this description
          </Button>
        )}
        <Button onClick={onClose} fullWidth={isPhone}>
          Dismiss
        </Button>
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        {target === 'synonyms'
          ? 'Added synonyms go into the form. Nothing is saved until you press Save.'
          : 'Replaces the description in the form. Nothing is saved until you press Save.'}
      </Typography>
    </Box>
  );

  const body = (
    <>
      {controls}
      {errorBanner}
      {loading ? loadingRows : target === 'synonyms' ? synonymList : descriptionList}
    </>
  );

  const contextDialog = (
    <GenerationContextDialog
      open={contextOpen}
      modelId={modelId}
      modelName={info?.modelName}
      purpose="request"
      override={override}
      modelVersion={info?.modelVersion}
      canEdit
      saveNow
      onClose={() => setContextOpen(false)}
      onSaved={(ctx) => info?.onContextSaved(ctx)}
      onApply={({ override: next }) => {
        setContextOpen(false);
        // Same context as before: ask again anyway, so the person sees the result of their choice
        if (next === override) void ask(mode, next);
        else setOverride(next);
      }}
    />
  );

  if (isPhone) {
    return (
      <>
        <Drawer
          anchor="bottom"
          open
          onClose={onClose}
          // The editors are dialogs: at the drawer's own layer it would open behind them
          sx={{ zIndex: 'modal' }}
          PaperProps={{
            'aria-label': title,
            sx: { maxHeight: '88vh', borderTopLeftRadius: 16, borderTopRightRadius: 16, display: 'flex', flexDirection: 'column' },
          } as object}
        >
          <Box sx={{ display: 'flex', justifyContent: 'center', pt: 1 }} aria-hidden>
            <Box sx={{ width: 40, height: 4, borderRadius: 2, bgcolor: 'divider' }} />
          </Box>
          <Box sx={{ px: 2, pt: 1 }}>{header}</Box>
          <Stack spacing={1.5} sx={{ px: 2, pb: 2, overflowY: 'auto', flex: '1 1 auto' }}>
            {body}
          </Stack>
          {footer && <Box sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: 'divider' }}>{footer}</Box>}
        </Drawer>
        {contextDialog}
      </>
    );
  }

  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {header}
      {body}
      {footer}
      {contextDialog}
    </Paper>
  );
}
