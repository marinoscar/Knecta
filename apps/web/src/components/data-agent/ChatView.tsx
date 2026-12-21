import { useRef, useEffect, useState, useCallback } from 'react';
import { Box, Typography, IconButton, Fade, Snackbar, Alert, useTheme } from '@mui/material';
import { KeyboardArrowDown as ArrowDownIcon } from '@mui/icons-material';
import { ChatMessage } from './ChatMessage';
import { ChatHeader } from './ChatHeader';
import { CHAT_COLUMN_MAX_WIDTH, CHAT_COLUMN_PX } from './layout';
import { PhaseIndicator } from './PhaseIndicator';
import { StepResultPreview } from './StepResultPreview';
import type { DataChat, DataChatMessage, DataAgentStreamEvent } from '../../types';
import { usePermissions } from '../../hooks/usePermissions';
import { createVerifiedQuery } from '../../services/api';
import { VerifiedQueryDialog, type VerifiedQueryFormValues } from '../ontologies/VerifiedQueryDialog';
import { executedSqlOf, questionFor } from './verifiedQuery';

interface ChatViewProps {
  chat: DataChat | null;
  messages: DataChatMessage[];
  streamEvents: DataAgentStreamEvent[];
  isStreaming: boolean;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<void>;
  insightsPanelOpen: boolean;
  onToggleInsightsPanel: () => void;
  onClarificationAnswer?: (originalQuestion: string, response: string) => void;
  onProceedWithAssumptions?: (originalQuestion: string, assumptions: string) => void;
  onOpenPreferences?: () => void;
  onShare?: () => void;
  selectedMessageId?: string;
  onMessageSelect?: (messageId: string) => void;
}

export function ChatView({
  chat,
  messages,
  streamEvents,
  isStreaming,
  onRename,
  onDelete,
  insightsPanelOpen,
  onToggleInsightsPanel,
  onClarificationAnswer,
  onProceedWithAssumptions,
  onOpenPreferences,
  onShare,
  selectedMessageId,
  onMessageSelect,
}: ChatViewProps) {
  const theme = useTheme();
  const { hasPermission } = usePermissions();
  // Verified queries change answers for everyone on the ontology: ontologies:write only (DA2.15)
  const canVerify = hasPermission('ontologies:write');
  const [verifyTarget, setVerifyTarget] = useState<{ messageId: string; initial: VerifiedQueryFormValues } | null>(null);
  const [verifiedNotice, setVerifiedNotice] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [userScrolled, setUserScrolled] = useState(false);

  // Auto-scroll to bottom on new messages (unless user has scrolled up).
  // While the answer streams in, jump instead of animating: a smooth scroll
  // restarted on every batch of text lags behind and reads as a manual scroll-up.
  useEffect(() => {
    if (!userScrolled && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
    }
  }, [messages, streamEvents, userScrolled, isStreaming]);

  // Track user scrolling
  const handleScroll = () => {
    if (containerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
      const isAtBottom = scrollHeight - scrollTop - clientHeight < 100;
      setUserScrolled(!isAtBottom);
    }
  };

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    setUserScrolled(false);
  }, []);

  if (!chat) {
    return (
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flex: 1,
        }}
      >
        <Typography variant="body1" color="text.secondary">
          Select a conversation or start a new one
        </Typography>
      </Box>
    );
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <ChatHeader
        chat={chat}
        insightsOpen={insightsPanelOpen}
        onToggleInsights={onToggleInsightsPanel}
        onShare={onShare}
        onOpenPreferences={onOpenPreferences}
        onRename={onRename}
        onDelete={onDelete}
      />

      {/* Messages */}
      <Box sx={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Box
          ref={containerRef}
          onScroll={handleScroll}
          sx={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            px: CHAT_COLUMN_PX,
            pt: 3,
            // The composer sits below the thread (not over it), so only the fade needs clearing.
            pb: 3,
            bgcolor: theme.palette.mode === 'dark' ? 'background.default' : 'grey.50',
          }}
        >
          {messages.length === 0 ? (
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                height: '100%',
              }}
            >
              <Typography variant="body1" color="text.secondary">
                Ask a question about your data to get started
              </Typography>
            </Box>
          ) : (
            <Box sx={{ maxWidth: CHAT_COLUMN_MAX_WIDTH, mx: 'auto' }}>
              {messages.map((message, index) => {
                const isSelectable = message.role === 'assistant' && message.status === 'complete' && onMessageSelect;
                const isSelected = message.id === selectedMessageId;

                return (
                  <Box
                    key={message.id}
                    onClick={isSelectable ? () => onMessageSelect?.(message.id) : undefined}
                    sx={{
                      cursor: isSelectable ? 'pointer' : 'default',
                      borderLeft: isSelected ? 3 : 0,
                      borderColor: isSelected ? 'primary.main' : 'transparent',
                      bgcolor: isSelected ? 'action.hover' : 'transparent',
                      borderRadius: 1,
                      pl: isSelected ? 1 : 0,
                      transition: 'all 0.15s ease',
                      '&:hover': isSelectable ? {
                        bgcolor: 'action.hover',
                      } : {},
                    }}
                  >
                    <ChatMessage
                      message={message}
                      isStreaming={isStreaming}
                      onMarkVerified={(() => {
                        if (!canVerify || !chat || message.role !== 'assistant' || message.status !== 'complete') return undefined;
                        const sql = executedSqlOf(message);
                        if (!sql) return undefined;
                        return () =>
                          setVerifyTarget({
                            messageId: message.id,
                            initial: { question: questionFor(messages, index), sql, notes: '' },
                          });
                      })()}
                      onClarificationAnswer={(response) => {
                        const prevUserMsg = index > 0 ? messages[index - 1] : null;
                        const originalQuestion =
                          prevUserMsg?.role === 'user' ? prevUserMsg.content : '';
                        onClarificationAnswer?.(originalQuestion, response);
                      }}
                      onProceedWithAssumptions={() => {
                        const prevUserMsg = index > 0 ? messages[index - 1] : null;
                        const originalQuestion =
                          prevUserMsg?.role === 'user' ? prevUserMsg.content : '';
                        const assumptions = (
                          message.metadata?.clarificationQuestions || []
                        )
                          .map((q) => q.assumption)
                          .join('; ');
                        onProceedWithAssumptions?.(originalQuestion, assumptions);
                      }}
                    />
                    {message.role === 'assistant' &&
                      message.status === 'generating' &&
                      index === messages.length - 1 &&
                      streamEvents.length > 0 && (
                        <>
                          <PhaseIndicator events={streamEvents} isStreaming={isStreaming} />
                          {/* Early result tables; the final message replaces them */}
                          <StepResultPreview events={streamEvents} />
                        </>
                      )}
                  </Box>
                );
              })}
              <div ref={messagesEndRef} />
            </Box>
          )}
        </Box>

        {/* Gradient fade overlay */}
        <Box
          sx={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0,
            height: 40,
            background: `linear-gradient(to bottom, transparent, ${
              theme.palette.mode === 'dark'
                ? theme.palette.background.default
                : theme.palette.grey[50]
            })`,
            pointerEvents: 'none',
            zIndex: 1,
          }}
        />

        {/* Scroll to bottom button */}
        <Fade in={userScrolled}>
          <IconButton
            onClick={scrollToBottom}
            aria-label="Scroll to bottom"
            size="small"
            sx={{
              position: 'absolute',
              bottom: (t) => t.spacing(2),
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 2,
              bgcolor: 'background.paper',
              boxShadow: theme.palette.mode === 'dark'
                ? '0 2px 8px rgba(0, 0, 0, 0.5)'
                : '0 2px 8px rgba(0, 0, 0, 0.15)',
              border: 1,
              borderColor: theme.palette.mode === 'dark'
                ? 'rgba(255, 255, 255, 0.1)'
                : 'rgba(0, 0, 0, 0.08)',
              width: 36,
              height: 36,
              '&:hover': {
                bgcolor: theme.palette.mode === 'dark'
                  ? 'rgba(255, 255, 255, 0.08)'
                  : 'rgba(0, 0, 0, 0.04)',
              },
            }}
          >
            <ArrowDownIcon fontSize="small" />
          </IconButton>
        </Fade>
      </Box>

      {chat && (
        <VerifiedQueryDialog
          open={verifyTarget !== null}
          title="Mark as verified"
          submitLabel="Save as verified"
          initial={verifyTarget?.initial ?? { question: '', sql: '', notes: '' }}
          onClose={() => setVerifyTarget(null)}
          onSubmit={async (values) => {
            await createVerifiedQuery(chat.ontologyId, {
              question: values.question,
              sql: values.sql,
              notes: values.notes || null,
              sourceMessageId: verifyTarget?.messageId ?? null,
            });
            setVerifyTarget(null);
            setVerifiedNotice(true);
          }}
        />
      )}

      <Snackbar open={verifiedNotice} autoHideDuration={4000} onClose={() => setVerifiedNotice(false)}>
        <Alert severity="success" variant="filled" onClose={() => setVerifiedNotice(false)} sx={{ width: '100%' }}>
          Saved as a verified query for this ontology
        </Alert>
      </Snackbar>
    </Box>
  );
}
