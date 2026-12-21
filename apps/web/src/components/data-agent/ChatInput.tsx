import { useState, useRef, useEffect } from 'react';
import { Box, OutlinedInput, IconButton, InputAdornment, Tooltip, ToggleButton, ToggleButtonGroup, Typography, useTheme } from '@mui/material';
import { ArrowUpward as SendIcon, Language as LanguageIcon, StopRounded as StopIcon } from '@mui/icons-material';
import type { AgentMode } from '../../types';
import { DEEP_RESEARCH_HINT, MODE_LABELS } from './researchView';

interface ChatInputProps {
  /** `mode` is sent with the question (DA4.16); Standard unless the person chose Deep research. */
  onSend: (content: string, mode: AgentMode) => void;
  /** `research.enabled` from GET /api/data-agent/features: the mode control is hidden when false. */
  researchAvailable?: boolean;
  isStreaming: boolean;
  disabled?: boolean;
  webSearchEnabled?: boolean;
  onToggleWebSearch?: () => void;
  globalWebSearchEnabled?: boolean;
  /** While streaming, the send button becomes Stop and calls this. */
  onStop?: () => void;
}

export function ChatInput({
  onSend,
  isStreaming,
  disabled = false,
  webSearchEnabled = false,
  onToggleWebSearch,
  globalWebSearchEnabled = false,
  onStop,
  researchAvailable = false,
}: ChatInputProps) {
  const theme = useTheme();
  const [value, setValue] = useState('');
  // Standard by default, and again after every sent question (DA4.16)
  const [mode, setMode] = useState<AgentMode>('standard');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const effectiveMode: AgentMode = researchAvailable ? mode : 'standard';

  const handleSubmit = () => {
    if (value.trim() && !isStreaming && !disabled) {
      onSend(value.trim(), effectiveMode);
      setValue('');
      setMode('standard');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  useEffect(() => {
    // Focus input when streaming stops
    if (!isStreaming && !disabled) {
      inputRef.current?.focus();
    }
  }, [isStreaming, disabled]);

  const placeholder = isStreaming
    ? 'Agent is thinking...'
    : disabled
    ? 'Chat is not available'
    : effectiveMode === 'deep_research'
    ? 'Ask a question to investigate...'
    : 'Ask a question about your data...';

  const canSend = value.trim() && !isStreaming && !disabled;

  const webSearchButton = globalWebSearchEnabled ? (
    <InputAdornment position="start">
      <Tooltip title={webSearchEnabled ? 'Web search enabled' : 'Web search'}>
        <IconButton
          onClick={onToggleWebSearch}
          size="small"
          disabled={disabled || isStreaming}
          aria-label={webSearchEnabled ? 'Disable web search' : 'Enable web search'}
          sx={{
            color: webSearchEnabled ? 'primary.main' : 'action.disabled',
            '&:hover': {
              color: webSearchEnabled ? 'primary.dark' : 'text.secondary',
              bgcolor: 'transparent',
            },
          }}
        >
          <LanguageIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </InputAdornment>
  ) : undefined;

  return (
    <Box
      sx={{
        px: 2,
        pt: 1.5,
        pb: 2,
        bgcolor: (theme) =>
          theme.palette.mode === 'dark'
            ? 'background.default'
            : 'grey.50',
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: 1,
          maxWidth: 900,
          mx: 'auto',
        }}
      >
        <OutlinedInput
          inputRef={inputRef}
          fullWidth
          multiline
          maxRows={5}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={isStreaming || disabled}
          startAdornment={webSearchButton}
          endAdornment={
            <InputAdornment position="end">
              {isStreaming && onStop ? (
                <Tooltip title="Stop">
                  <IconButton
                    onClick={onStop}
                    aria-label="Stop generating"
                    sx={{
                      bgcolor: theme.palette.primary.main,
                      color: theme.palette.primary.contrastText,
                      '&:hover': { bgcolor: theme.palette.primary.dark },
                      width: 36,
                      height: 36,
                    }}
                  >
                    <StopIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              ) : (
              <IconButton
                onClick={handleSubmit}
                disabled={!canSend}
                aria-label="Send question"
                sx={{
                  bgcolor: canSend ? theme.palette.primary.main : theme.palette.action.disabledBackground,
                  color: canSend ? theme.palette.primary.contrastText : theme.palette.action.disabled,
                  '&:hover': {
                    bgcolor: canSend ? theme.palette.primary.dark : theme.palette.action.disabledBackground,
                  },
                  width: 36,
                  height: 36,
                }}
              >
                <SendIcon fontSize="small" />
              </IconButton>
              )}
            </InputAdornment>
          }
          sx={{
            bgcolor: 'background.paper',
            borderRadius: 3,
            boxShadow: theme.palette.mode === 'dark'
              ? '0 2px 12px rgba(0, 0, 0, 0.4)'
              : '0 2px 12px rgba(0, 0, 0, 0.08)',
            '& .MuiOutlinedInput-notchedOutline': {
              borderRadius: 3,
              borderColor: theme.palette.mode === 'dark'
                ? 'rgba(255, 255, 255, 0.08)'
                : 'rgba(0, 0, 0, 0.08)',
            },
            '&:hover .MuiOutlinedInput-notchedOutline': {
              borderColor: theme.palette.mode === 'dark'
                ? 'rgba(255, 255, 255, 0.15)'
                : 'rgba(0, 0, 0, 0.15)',
            },
          }}
        />
      </Box>
      {researchAvailable && (
        <Box
          data-testid="mode-control"
          sx={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            columnGap: 1.5,
            rowGap: 0.5,
            maxWidth: 900,
            mx: 'auto',
            mt: 1,
          }}
        >
          <ToggleButtonGroup
            exclusive
            size="small"
            color="primary"
            value={effectiveMode}
            onChange={(_, next: AgentMode | null) => {
              if (next) setMode(next);
            }}
            aria-label="Answer mode"
            disabled={disabled || isStreaming}
          >
            {(['standard', 'deep_research'] as const).map((m) => (
              <ToggleButton
                key={m}
                value={m}
                aria-label={MODE_LABELS[m]}
                sx={{ minHeight: 44, px: 2, textTransform: 'none', fontWeight: 500 }}
              >
                {MODE_LABELS[m]}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          {effectiveMode === 'deep_research' && (
            <Typography variant="caption" color="text.secondary" data-testid="deep-research-hint">
              {DEEP_RESEARCH_HINT}
            </Typography>
          )}
        </Box>
      )}
    </Box>
  );
}
