import { FormControlLabel, Stack, Switch, Typography } from '@mui/material';
import { AskComposer } from '../ask';
import { ModelSelector } from './ModelSelector';
import type { AgentMode, LLMProviderInfo } from '../../types';
import { CHAT_COLUMN_MAX_WIDTH, CHAT_COLUMN_PX } from './layout';

/** Stands in for the chat's ontology id when the caller does not pass one: the scope is fixed anyway. */
const CURRENT_CHAT_SCOPE = 'current-chat';

/** Offered when Deep research is switched on (`research.enabled` of GET /api/data-agent/features, #349). */
const CHAT_MODES: AgentMode[] = ['standard', 'deep_research'];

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
  /** The chat's ontology, shown as the fixed scope and in the placeholder. */
  ontologyId?: string;
  ontologyName?: string;
  /** Model choice for the chat, offered in the options menu when there is more than one provider. */
  providers?: LLMProviderInfo[];
  selectedProvider?: string | null;
  onProviderChange?: (provider: string) => void;
}

/** The chat's question box: the shared composer, docked, with the scope fixed to the chat's ontology. */
export function ChatInput({
  onSend,
  isStreaming,
  disabled = false,
  webSearchEnabled = false,
  onToggleWebSearch,
  globalWebSearchEnabled = false,
  onStop,
  ontologyId,
  ontologyName,
  providers,
  selectedProvider = null,
  onProviderChange,
  researchAvailable = false,
}: ChatInputProps) {
  const scopeId = ontologyId ?? CURRENT_CHAT_SCOPE;

  const placeholder = isStreaming
    ? 'Agent is thinking...'
    : disabled
      ? 'Chat is not available'
      : ontologyName
        ? `Ask a follow-up about ${ontologyName}…`
        : 'Ask a question about your data...';

  const showModel = !!providers && providers.length > 1 && !!onProviderChange;
  const options =
    globalWebSearchEnabled || showModel ? (
      <Stack spacing={2}>
        {showModel && (
          <Stack spacing={0.5}>
            <Typography variant="caption" color="text.secondary">
              Model
            </Typography>
            <ModelSelector
              providers={providers!}
              selectedProvider={selectedProvider}
              onChange={onProviderChange!}
              disabled={disabled || isStreaming}
              ariaLabel="Model"
            />
          </Stack>
        )}
        {globalWebSearchEnabled && (
          <FormControlLabel
            control={
              <Switch
                checked={webSearchEnabled}
                onChange={() => onToggleWebSearch?.()}
                disabled={disabled || isStreaming}
              />
            }
            label="Web search"
            sx={{ minHeight: 44, mr: 0 }}
          />
        )}
      </Stack>
    ) : undefined;

  return (
    <Stack
      sx={{
        px: CHAT_COLUMN_PX,
        pt: 1.5,
        pb: 2,
        bgcolor: (theme) => (theme.palette.mode === 'dark' ? 'background.default' : 'grey.50'),
      }}
    >
      {/* The same column as the thread's messages. */}
      <Stack sx={{ width: '100%', maxWidth: CHAT_COLUMN_MAX_WIDTH, mx: 'auto' }}>
        <AskComposer
          variant="docked"
          scopeLocked
          ontologies={ontologyName ? [{ id: scopeId, name: ontologyName }] : []}
          ontologyId={scopeId}
          onSubmit={(q) => onSend(q.text, q.mode)}
          modes={researchAvailable ? CHAT_MODES : undefined}
          busy={isStreaming}
          onStop={onStop}
          disabled={disabled}
          placeholder={placeholder}
          autoFocus
          options={options}
        />
      </Stack>
    </Stack>
  );
}
