import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import {
  Box,
  Button,
  IconButton,
  InputBase,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  MenuList,
  Popover,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import {
  ArrowForward as ArrowForwardIcon,
  Check as CheckIcon,
  ExpandMore as ExpandMoreIcon,
  StopRounded as StopIcon,
  Tune as TuneIcon,
} from '@mui/icons-material';
import { ErrorBanner, useBreakpoint } from '../../ui';

export type AskMode = 'standard' | 'deep_research';

export interface AskSubmission {
  text: string;
  ontologyId: string;
  mode: AskMode;
}

export interface AskComposerProps {
  /** hero: home (two text rows, controls on a second row). docked: chat (one row, grows to six). */
  variant: 'hero' | 'docked';
  /** Controlled when given, else internal state. */
  value?: string;
  onChange?: (v: string) => void;
  /** `false`: the question was not taken, so its text and mode stay in the box. */
  onSubmit: (q: AskSubmission) => void | false | Promise<void | false>;
  /** Offered scopes. */
  ontologies: { id: string; name: string }[];
  ontologyId: string | null;
  onOntologyChange?: (id: string) => void;
  /** The scope is shown, not changeable (the chat). */
  scopeLocked?: boolean;
  /** Absent or one entry: no mode control is rendered. */
  modes?: AskMode[];
  /** While streaming, "Ask" becomes "Stop". */
  busy?: boolean;
  onStop?: () => void;
  disabled?: boolean;
  /** Shown under the box. */
  disabledReason?: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** The options menu content (model selector, web search). */
  options?: ReactNode;
  /** Receives the text area, so the page can focus it (home's starter questions). */
  inputRef?: MutableRefObject<HTMLTextAreaElement | null>;
}

export const MODE_LABEL: Record<AskMode, string> = {
  standard: 'Standard',
  deep_research: 'Deep research',
};

export const MODE_HINT: Record<AskMode, string> = {
  standard: 'Standard gives a direct answer with the query behind it, usually in seconds.',
  deep_research:
    'Deep research plans the work through your business concepts, runs several queries and returns a report with its evidence. Takes a few minutes.',
};

/** Past this many ontologies the scope menu gets a search field. */
export const SCOPE_SEARCH_THRESHOLD = 8;

/** The docked composer is one row only when it is itself at least this wide (px); narrower, the controls go under the text. */
const ONE_ROW_MIN_WIDTH = 600;
/** The same, when the Standard / Deep research switch is shown. */
const ONE_ROW_MIN_WIDTH_WITH_MODES = 760;
/** The least width (px) the text keeps on one row. */
const ONE_ROW_TEXT_MIN_WIDTH = 160;
/** Below this composer width (px) the controls may wrap to a further row. */
const CONTROLS_WRAP_BELOW = 480;

const SCOPE_ACCESSIBLE_NAME = 'Change the data this question is asked of';

function isPromiseLike(v: unknown): v is PromiseLike<unknown> {
  return !!v && typeof (v as PromiseLike<unknown>).then === 'function';
}

/**
 * The one question box of the product (epic #397, HOME.3): text, data scope,
 * answer mode and "Ask". Home uses the hero variant; the chat docks it.
 */
export function AskComposer({
  variant,
  value,
  onChange,
  onSubmit,
  ontologies,
  ontologyId,
  onOntologyChange,
  scopeLocked = false,
  modes,
  busy = false,
  onStop,
  disabled = false,
  disabledReason,
  placeholder,
  autoFocus = false,
  options,
  inputRef: externalInputRef,
}: AskComposerProps) {
  const { isPhone } = useBreakpoint();
  const baseId = useId();
  const inputId = `${baseId}-question`;
  const hintId = `${baseId}-hint`;
  const reasonId = `${baseId}-reason`;
  const optionsId = `${baseId}-options`;
  const scopeMenuId = `${baseId}-scope`;
  const modeMenuId = `${baseId}-mode`;

  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = useState('');
  const text = isControlled ? value : internalValue;
  const setText = (v: string) => {
    if (!isControlled) setInternalValue(v);
    onChange?.(v);
  };

  const showModes = !!modes && modes.includes('standard') && modes.includes('deep_research');
  const [mode, setMode] = useState<AskMode>('standard');
  const effectiveMode: AskMode = showModes ? mode : 'standard';

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const setInputRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      inputRef.current = el;
      if (externalInputRef) externalInputRef.current = el;
    },
    [externalInputRef],
  );

  useEffect(() => {
    if (autoFocus && !busy && !disabled) inputRef.current?.focus();
  }, [autoFocus, busy, disabled]);

  const selected = ontologies.find((o) => o.id === ontologyId) ?? null;
  const scopeChangeable = !scopeLocked && ontologies.length > 1 && !!onOntologyChange;

  const canSubmit = text.trim().length > 0 && ontologyId !== null && !disabled && !busy && !pending;

  const submit = async () => {
    if (!canSubmit || ontologyId === null) return;
    const q: AskSubmission = { text: text.trim(), ontologyId, mode: effectiveMode };
    setError(null);
    try {
      let result = onSubmit(q);
      if (isPromiseLike(result)) {
        setPending(true);
        result = await result;
      }
      if (result === false) return;
      if (!isControlled) setInternalValue('');
      setMode('standard');
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Your question could not be sent.');
    } finally {
      setPending(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  // --- Scope picker -------------------------------------------------------
  const [scopeAnchor, setScopeAnchor] = useState<HTMLElement | null>(null);
  const [scopeQuery, setScopeQuery] = useState('');
  const searchable = ontologies.length > SCOPE_SEARCH_THRESHOLD;
  const filteredOntologies = useMemo(() => {
    const q = scopeQuery.trim().toLowerCase();
    return q ? ontologies.filter((o) => o.name.toLowerCase().includes(q)) : ontologies;
  }, [ontologies, scopeQuery]);

  const closeScope = () => {
    setScopeAnchor(null);
    setScopeQuery('');
  };

  const scopeDot = (
    <Box
      component="span"
      aria-hidden
      sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'primary.main', flex: 'none' }}
    />
  );

  const scopeText = selected ? (
    isPhone ? (
      <Box component="span" sx={{ fontWeight: 600, color: 'text.primary' }}>
        {selected.name}
      </Box>
    ) : (
      <>
        <Box component="span" sx={{ color: 'text.secondary' }}>
          Asking
        </Box>{' '}
        <Box component="strong" sx={{ fontWeight: 600, color: 'text.primary' }}>
          {selected.name}
        </Box>
      </>
    )
  ) : (
    <Box component="span" sx={{ color: 'text.secondary' }}>
      Choose the data
    </Box>
  );

  let scopeControl: ReactNode = null;
  if (scopeChangeable) {
    scopeControl = (
      <>
        <Button
          variant="outlined"
          color="inherit"
          aria-label={SCOPE_ACCESSIBLE_NAME}
          aria-haspopup="menu"
          aria-expanded={scopeAnchor ? 'true' : undefined}
          aria-controls={scopeAnchor ? scopeMenuId : undefined}
          onClick={(e) => setScopeAnchor(e.currentTarget)}
          disabled={disabled}
          endIcon={<ExpandMoreIcon fontSize="small" />}
          data-testid="ask-scope"
          sx={{
            textTransform: 'none',
            borderColor: 'divider',
            gap: 1,
            minHeight: { xs: 44, sm: 36 },
            maxWidth: { xs: 180, sm: 280 },
            flex: '0 1 auto',
            '& .ask-scope-label': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          }}
        >
          {scopeDot}
          <Box component="span" className="ask-scope-label">
            {scopeText}
          </Box>
        </Button>
        <Popover
          open={!!scopeAnchor}
          anchorEl={scopeAnchor}
          onClose={closeScope}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          transformOrigin={{ vertical: 'top', horizontal: 'left' }}
          slotProps={{ paper: { sx: { minWidth: 240, maxWidth: 360, maxHeight: 420 } } }}
        >
          {searchable && (
            <Box sx={{ p: 1.5, pb: 0.5 }}>
              <TextField
                size="small"
                fullWidth
                autoFocus
                placeholder="Search data"
                value={scopeQuery}
                onChange={(e) => setScopeQuery(e.target.value)}
                inputProps={{ 'aria-label': 'Search data' }}
              />
            </Box>
          )}
          <MenuList
            id={scopeMenuId}
            aria-label="Data to ask"
            autoFocusItem={!searchable}
            dense={!isPhone}
          >
            {filteredOntologies.length === 0 && (
              <MenuItem disabled>
                <ListItemText primary="No data matches" />
              </MenuItem>
            )}
            {filteredOntologies.map((o) => {
              const isSelected = o.id === ontologyId;
              return (
                <MenuItem
                  key={o.id}
                  role="menuitemradio"
                  aria-checked={isSelected}
                  selected={isSelected}
                  onClick={() => {
                    onOntologyChange?.(o.id);
                    closeScope();
                  }}
                  sx={{ minHeight: { xs: 44, sm: 36 } }}
                >
                  <ListItemIcon>{isSelected ? <CheckIcon fontSize="small" /> : null}</ListItemIcon>
                  <ListItemText primary={o.name} />
                </MenuItem>
              );
            })}
          </MenuList>
        </Popover>
      </>
    );
  } else if (selected) {
    scopeControl = (
      <Box
        data-testid="ask-scope-label"
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 1,
          minHeight: { xs: 44, sm: 36 },
          px: 1,
          typography: 'body2',
          minWidth: 0,
          maxWidth: { xs: 180, sm: 280 },
          flex: '0 1 auto',
        }}
      >
        {scopeDot}
        <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {scopeText}
        </Box>
      </Box>
    );
  }

  // --- Mode control -------------------------------------------------------
  const [modeAnchor, setModeAnchor] = useState<HTMLElement | null>(null);
  let modeControl: ReactNode = null;
  if (showModes) {
    modeControl = isPhone ? (
      <>
        <Button
          variant="outlined"
          color="inherit"
          aria-label={`Answer mode: ${MODE_LABEL[effectiveMode]}`}
          aria-haspopup="menu"
          aria-expanded={modeAnchor ? 'true' : undefined}
          aria-controls={modeAnchor ? modeMenuId : undefined}
          onClick={(e) => setModeAnchor(e.currentTarget)}
          disabled={disabled}
          endIcon={<ExpandMoreIcon fontSize="small" />}
          sx={{ textTransform: 'none', borderColor: 'divider', minHeight: 44, flex: 'none', whiteSpace: 'nowrap' }}
        >
          {MODE_LABEL[effectiveMode]}
        </Button>
        <Menu id={modeMenuId} anchorEl={modeAnchor} open={!!modeAnchor} onClose={() => setModeAnchor(null)}>
          {(['standard', 'deep_research'] as AskMode[]).map((m) => (
            <MenuItem
              key={m}
              role="menuitemradio"
              aria-checked={m === effectiveMode}
              selected={m === effectiveMode}
              onClick={() => {
                setMode(m);
                setModeAnchor(null);
              }}
              sx={{ minHeight: 44 }}
            >
              {MODE_LABEL[m]}
            </MenuItem>
          ))}
        </Menu>
      </>
    ) : (
      <ToggleButtonGroup
        exclusive
        size="small"
        value={effectiveMode}
        onChange={(_, m: AskMode | null) => {
          if (m) setMode(m);
        }}
        aria-label="Answer mode"
        disabled={disabled}
        sx={{ flex: 'none', '& .MuiToggleButton-root': { textTransform: 'none', px: 1.5, minHeight: 36, whiteSpace: 'nowrap' } }}
      >
        <ToggleButton value="standard">{MODE_LABEL.standard}</ToggleButton>
        <ToggleButton value="deep_research">{MODE_LABEL.deep_research}</ToggleButton>
      </ToggleButtonGroup>
    );
  }

  // --- Options ------------------------------------------------------------
  const [optionsAnchor, setOptionsAnchor] = useState<HTMLElement | null>(null);
  const hasOptions = options !== undefined && options !== null && options !== false && options !== '';
  const optionsControl = hasOptions ? (
    <>
      <Tooltip title="More options">
        <span>
          <IconButton
            aria-label="More options"
            aria-haspopup="dialog"
            aria-expanded={optionsAnchor ? 'true' : undefined}
            aria-controls={optionsAnchor ? optionsId : undefined}
            onClick={(e) => setOptionsAnchor(e.currentTarget)}
            disabled={disabled}
            sx={{ width: { xs: 44, sm: 36 }, height: { xs: 44, sm: 36 }, flex: 'none' }}
          >
            <TuneIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Popover
        id={optionsId}
        open={!!optionsAnchor}
        anchorEl={optionsAnchor}
        onClose={() => setOptionsAnchor(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': 'More options', sx: { p: 2, minWidth: 240 } } as object }}
      >
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>{options}</Box>
      </Popover>
    </>
  ) : null;

  // --- Ask / Stop ---------------------------------------------------------
  const showStop = busy && !!onStop;
  let actionControl: ReactNode;
  if (showStop) {
    actionControl = isPhone ? (
      <IconButton
        aria-label="Stop generating"
        onClick={onStop}
        sx={{
          flex: 'none',
          width: 44,
          height: 44,
          bgcolor: 'primary.main',
          color: 'primary.contrastText',
          '&:hover': { bgcolor: 'primary.dark' },
        }}
      >
        <StopIcon fontSize="small" />
      </IconButton>
    ) : (
      <Button
        variant="contained"
        aria-label="Stop generating"
        onClick={onStop}
        startIcon={<StopIcon fontSize="small" />}
        sx={{ minHeight: 36, flex: 'none' }}
      >
        Stop
      </Button>
    );
  } else {
    actionControl = isPhone ? (
      <IconButton
        aria-label="Ask"
        onClick={() => void submit()}
        disabled={!canSubmit}
        sx={{
          flex: 'none',
          width: 44,
          height: 44,
          bgcolor: 'primary.main',
          color: 'primary.contrastText',
          '&:hover': { bgcolor: 'primary.dark' },
          '&.Mui-disabled': { bgcolor: 'action.disabledBackground', color: 'action.disabled' },
        }}
      >
        <ArrowForwardIcon fontSize="small" />
      </IconButton>
    ) : (
      <Button
        variant="contained"
        onClick={() => void submit()}
        disabled={!canSubmit}
        endIcon={<ArrowForwardIcon fontSize="small" />}
        sx={{ minHeight: 36, flex: 'none' }}
      >
        Ask
      </Button>
    );
  }

  // --- Layout -------------------------------------------------------------
  const describedBy = [showModes ? hintId : null, disabled && disabledReason ? reasonId : null]
    .filter(Boolean)
    .join(' ') || undefined;

  // Docked from `sm` up: one row, but only while the composer itself is wide enough for it.
  const oneRowQuery =
    variant === 'docked' && !isPhone
      ? `@container (min-width: ${showModes ? ONE_ROW_MIN_WIDTH_WITH_MODES : ONE_ROW_MIN_WIDTH}px)`
      : null;

  const textArea = (
    <>
      <Box component="label" htmlFor={inputId} sx={visuallyHidden}>
        Your question
      </Box>
      <InputBase
        id={inputId}
        inputRef={setInputRef}
        multiline
        fullWidth
        minRows={variant === 'hero' ? 2 : 1}
        maxRows={6}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (error) setError(null);
        }}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        disabled={disabled || busy}
        inputProps={{ 'aria-describedby': describedBy }}
        sx={{
          flex: 1,
          minWidth: 0,
          typography: 'body1',
          px: 1,
          py: 0.75,
          // On one row the text keeps a usable width; the scope label gives way first.
          ...(oneRowQuery ? { [oneRowQuery]: { minWidth: ONE_ROW_TEXT_MIN_WIDTH } } : {}),
        }}
      />
    </>
  );

  return (
    // A size container: the layout follows the width the composer is given (the chat column
    // narrows when the Insights panel opens), not the width of the window.
    <Box data-testid="ask-composer" data-variant={variant} sx={{ containerType: 'inline-size' }}>
      <Box
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 3,
          bgcolor: 'background.paper',
          p: variant === 'hero' ? 1.5 : 1,
          transition: (theme) => theme.transitions.create('border-color'),
          '&:focus-within': { borderColor: 'primary.main' },
          // Text first, then a row of controls.
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          // Docked, and wide enough for the text and every control: one row.
          ...(oneRowQuery ? { [oneRowQuery]: { flexDirection: 'row', alignItems: 'flex-end' } } : {}),
        }}
      >
        {textArea}
        <Box
          data-testid="ask-controls"
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            minWidth: 0,
            // The scope label shrinks (ellipsis) before anything wraps; a row too narrow
            // even for that wraps. Nothing may leave the box.
            flexWrap: isPhone ? 'wrap' : 'nowrap',
            [`@container (max-width: ${CONTROLS_WRAP_BELOW - 1}px)`]: { flexWrap: 'wrap' },
            ...(oneRowQuery
              ? { [oneRowQuery]: { flex: '0 1 auto', '& > .ask-spacer': { display: 'none' } } }
              : {}),
          }}
        >
          {scopeControl}
          {modeControl}
          <Box className="ask-spacer" sx={{ flex: 1 }} />
          {optionsControl}
          {actionControl}
        </Box>
      </Box>

      {showModes && (
        <Typography id={hintId} variant="body2" color="text.secondary" sx={{ mt: 1, px: 0.5 }}>
          {MODE_HINT[effectiveMode]}
        </Typography>
      )}
      {disabled && disabledReason && (
        <Typography id={reasonId} variant="body2" color="text.secondary" sx={{ mt: 1, px: 0.5 }}>
          {disabledReason}
        </Typography>
      )}
      {error && (
        <Box sx={{ mt: 1 }}>
          <ErrorBanner
            error={error}
            retryLabel="Try again"
            onRetry={() => void submit()}
            onClose={() => setError(null)}
          />
        </Box>
      )}
    </Box>
  );
}
