import { useRef, useEffect, useState, useCallback } from 'react';
import type { Ref } from 'react';
import { Box, Typography, IconButton, Fade, Snackbar, Alert, Button, useTheme } from '@mui/material';
import { KeyboardArrowDown as ArrowDownIcon, TravelExplore as ResearchIcon } from '@mui/icons-material';
import { ChatMessage } from './ChatMessage';
import { ChatHeader, ShowChatListButton } from './ChatHeader';
import { CHAT_COLUMN_MAX_WIDTH, CHAT_COLUMN_PX } from './layout';
import { AgentProgressFeed } from './AgentProgressFeed';
import { answerErrorText } from './answerError';
import { StepResultPreview } from './StepResultPreview';
import { FollowUpSuggestions } from './FollowUpSuggestions';
import { ResearchRunPanel, type AnswerNowState } from './ResearchRunPanel';
import { canInvestigateFurther, isResearchMessage, questionBefore } from './researchView';
import type { AgentMode, DataChat, DataChatMessage, DataAgentStreamEvent } from '../../types';
import { usePermissions } from '../../hooks/usePermissions';
import { createVerifiedQuery } from '../../services/api';
import { ConnectionNotice } from '../../ui';
import { VerifiedQueryDialog, type VerifiedQueryFormValues } from '../ontologies/VerifiedQueryDialog';
import { savableSqlOf, questionFor } from './verifiedQuery';
import { clarifiedQuestion } from './clarificationReply';

interface ChatViewProps {
  chat: DataChat | null;
  messages: DataChatMessage[];
  streamEvents: DataAgentStreamEvent[];
  isStreaming: boolean;
  /** The page lost the answer being written and catches up with it (#817). */
  connectionLost?: boolean;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<void>;
  insightsPanelOpen: boolean;
  onToggleInsightsPanel: () => void;
  /** `originalQuestion`: the question before the first round of clarification (#850). `mode`: the mode of the message that asked (a Deep research clarification is answered in Deep research). */
  onClarificationAnswer?: (originalQuestion: string, response: string, mode?: AgentMode) => void;
  onProceedWithAssumptions?: (originalQuestion: string, assumptions: string, mode?: AgentMode) => void;
  onOpenPreferences?: () => void;
  onShare?: () => void;
  /** Sends a suggested follow-up (DA4.22) as the next question, in Standard mode. */
  onFollowUp?: (question: string) => void;
  selectedMessageId?: string;
  onMessageSelect?: (messageId: string) => void;
  /** "View SQL" on an answer card (DA4.21): open the Insights panel at the SQL section for that message. */
  onViewSql?: (messageId: string) => void;
  /** "Investigate further" on a completed Standard data answer (DA4.16): resends its question in Deep research. Hidden without it. */
  onInvestigateFurther?: (question: string) => void;
  /** "Answer now" of the running Deep research answer (DA4.16). */
  onAnswerNow?: () => void;
  answerNowState?: AnswerNowState;
  /** "View queries" of a research finding (DA4.16): the Insights panel at that finding's queries. */
  onViewFindingQueries?: (messageId: string, findingId: string) => void;
  /** The chat list beside the chat is hidden: with `onShowChatList`, the header leads with "Show chat list". */
  chatListCollapsed?: boolean;
  onShowChatList?: () => void;
  showChatListButtonRef?: Ref<HTMLButtonElement>;
  /** Stops the running answer: offered on the activity line when a model call is slow (DA5.2). */
  onStop?: () => void;
  /** The activity log's open state while an answer runs, remembered per user (DA5.2). */
  activityLogOpen?: boolean;
  onActivityLogOpenChange?: (open: boolean) => void;
  /** `features.diagnostics.enabled` (DIAG.6): the header offers "Download chat diagnostics", except on a benchmark trial chat. */
  diagnosticsEnabled?: boolean;
  /** `features.feedback.enabled` (ANS.9): off, no answer can be rated; a rating already given shows read-only. Default on. */
  feedbackEnabled?: boolean;
}

/** Sub-question texts of a stored research brief, for its rebuilt activity log. */
function subQuestionTexts(message: DataChatMessage): Record<string, string> | undefined {
  const subs = message.metadata?.research?.brief?.subQuestions;
  if (!subs?.length) return undefined;
  return Object.fromEntries(subs.map((s) => [s.id, s.text]));
}

export function ChatView({
  chat,
  messages,
  streamEvents,
  isStreaming,
  connectionLost = false,
  onRename,
  onDelete,
  insightsPanelOpen,
  onToggleInsightsPanel,
  onClarificationAnswer,
  onProceedWithAssumptions,
  onOpenPreferences,
  onShare,
  onFollowUp,
  selectedMessageId,
  onMessageSelect,
  onViewSql,
  onInvestigateFurther,
  onAnswerNow,
  answerNowState,
  onViewFindingQueries,
  chatListCollapsed = false,
  onShowChatList,
  showChatListButtonRef,
  onStop,
  activityLogOpen,
  onActivityLogOpenChange,
  diagnosticsEnabled = false,
  feedbackEnabled = true,
}: ChatViewProps) {
  const theme = useTheme();
  const { hasPermission } = usePermissions();
  // Verified queries change answers for everyone on the ontology: ontologies:write only (DA2.15)
  const canVerify = hasPermission('ontologies:write');
  // A research report links to the ontology's business view only for a user who can open it (#508)
  const canOpenOntology = hasPermission('ontologies:read');
  // An unconfirmed relationship is checked in the semantic model by someone who may write there (#649)
  const checkModelId = hasPermission('semantic_models:read') && hasPermission('semantic_models:write') ? chat?.ontology?.semanticModelId : undefined;
  // The owner rates answers of their own chats (DA4.18); a benchmark trial chat takes no feedback.
  // `benchmarkId` comes with the chat from the API (all its columns) but is not on the web type.
  const isBenchmarkChat = Boolean((chat as (DataChat & { benchmarkId?: string | null }) | null)?.benchmarkId);
  const ownChatId = chat && !isBenchmarkChat && hasPermission('data_agent:write') ? chat.id : undefined;
  // With feedback switched off (ANS.9) there are no buttons, but a rating already given still shows.
  const feedbackChatId = feedbackEnabled ? ownChatId : undefined;
  const showGivenFeedback = Boolean(ownChatId) && !feedbackEnabled;
  const [verifyTarget, setVerifyTarget] = useState<{ messageId: string; initial: VerifiedQueryFormValues } | null>(null);
  const [verifiedNotice, setVerifiedNotice] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [userScrolled, setUserScrolled] = useState(false);
  const last = messages[messages.length - 1];
  const showConnectionLost = connectionLost && last?.role === 'assistant' && last.status === 'generating';

  // Auto-scroll to bottom on new messages (unless user has scrolled up).
  // While the answer streams in, jump instead of animating: a smooth scroll
  // restarted on every batch of text lags behind and reads as a manual scroll-up.
  useEffect(() => {
    if (!userScrolled && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
    }
    // The connection notice takes height from the thread: stay at its end
  }, [messages, streamEvents, userScrolled, isStreaming, showConnectionLost]);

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
          position: 'relative',
        }}
      >
        {/* No header yet (the chat is loading, or failed to load): the hidden list can still be brought back. */}
        {chatListCollapsed && onShowChatList && (
          <ShowChatListButton
            ref={showChatListButtonRef}
            onClick={onShowChatList}
            sx={{ position: 'absolute', top: 8, left: 8 }}
          />
        )}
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
        chatListCollapsed={chatListCollapsed}
        onShowChatList={onShowChatList}
        showChatListButtonRef={showChatListButtonRef}
        diagnosticsEnabled={diagnosticsEnabled && !isBenchmarkChat}
      />

      {/* Messages */}
      <Box sx={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Box
          ref={containerRef}
          data-testid="chat-thread"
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
                // The stream's events belong to the answer they were sent for (stamped
                // by useDataChat); unstamped events go to the answer being written.
                const runFor = streamEvents[0]?.clientMessageId;
                const feedEvents =
                  message.role === 'assistant' &&
                  streamEvents.length > 0 &&
                  (runFor
                    ? runFor === message.id
                    : message.status === 'generating' && index === messages.length - 1)
                    ? streamEvents
                    : null;
                // A Deep research run while it streams shows its brief, findings and "Answer now" (DA4.16)
                const researchRun =
                  feedEvents !== null &&
                  (isResearchMessage(message) || feedEvents.some((e) => e.type === 'research_brief' || e.type === 'sub_question_start'));
                const researchLive = researchRun && message.status === 'generating';
                const writing = message.role === 'assistant' && message.status === 'generating';
                const investigateQuestion =
                  onInvestigateFurther && !isStreaming && canInvestigateFurther(message) ? questionBefore(messages, index) : null;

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
                    {feedEvents && researchRun && (
                      <ResearchRunPanel
                        events={feedEvents}
                        isStreaming={isStreaming}
                        messageStatus={message.status}
                        totalMs={message.metadata?.durationMs ?? null}
                        onAnswerNow={researchLive && isStreaming ? onAnswerNow : undefined}
                        answerNowState={answerNowState}
                        activityLogOpen={activityLogOpen}
                        onActivityLogOpenChange={onActivityLogOpenChange}
                      />
                    )}
                    {feedEvents && !researchRun && (
                      <AgentProgressFeed
                        events={feedEvents}
                        isStreaming={isStreaming}
                        messageStatus={message.status}
                        totalMs={message.metadata?.durationMs ?? null}
                        errorMessage={answerErrorText(message.metadata?.error)}
                        onStop={message.status === 'generating' && isStreaming ? onStop : undefined}
                        logOpen={activityLogOpen}
                        onLogOpenChange={onActivityLogOpenChange}
                      />
                    )}
                    {/* After a reload, an answer's line and log come from its stored activity, also while it is written */}
                    {!feedEvents &&
                      message.role === 'assistant' &&
                      (message.metadata?.activity?.length ?? 0) > 0 && (
                        <AgentProgressFeed
                          events={[]}
                          storedActivity={message.metadata?.activity}
                          subQuestionText={subQuestionTexts(message)}
                          isStreaming={writing && isStreaming}
                          messageStatus={message.status}
                          startedAt={Date.parse(message.createdAt) || undefined}
                          totalMs={message.metadata?.durationMs ?? null}
                          errorMessage={answerErrorText(message.metadata?.error)}
                          onStop={writing && isStreaming ? onStop : undefined}
                          onAnswerNow={writing && isStreaming && isResearchMessage(message) ? onAnswerNow : undefined}
                          answerNowState={answerNowState}
                          logOpen={activityLogOpen}
                          onLogOpenChange={onActivityLogOpenChange}
                        />
                      )}
                    {/* While research runs, the panel above stands in for the typing dots */}
                    {!(researchLive && !message.content) && (
                    <ChatMessage
                      message={message}
                      isStreaming={isStreaming}
                      ontologyId={canOpenOntology ? chat?.ontologyId : undefined}
                      checkModelId={checkModelId}
                      onViewFindingQueries={
                        onViewFindingQueries && message.role === 'assistant'
                          ? (findingId) => onViewFindingQueries(message.id, findingId)
                          : undefined
                      }
                      answerActions={
                        investigateQuestion ? (
                          <Button
                            size="small"
                            variant="outlined"
                            color="secondary"
                            startIcon={<ResearchIcon />}
                            onClick={(e) => {
                              e.stopPropagation();
                              onInvestigateFurther?.(investigateQuestion);
                            }}
                            sx={{ minHeight: 44 }}
                            data-testid="investigate-further"
                          >
                            Investigate further
                          </Button>
                        ) : undefined
                      }
                      onViewSql={onViewSql && message.role === 'assistant' ? () => onViewSql(message.id) : undefined}
                      feedbackChatId={feedbackChatId}
                      showGivenFeedback={showGivenFeedback}
                      onMarkVerified={(() => {
                        if (!canVerify || !chat) return undefined;
                        const sql = savableSqlOf(message);
                        if (!sql) return undefined;
                        return () =>
                          setVerifyTarget({
                            messageId: message.id,
                            initial: { question: questionFor(messages, index), sql, notes: '' },
                          });
                      })()}
                      onClarificationAnswer={(response) => {
                        const originalQuestion = clarifiedQuestion(messages, index);
                        onClarificationAnswer?.(originalQuestion, response, isResearchMessage(message) ? 'deep_research' : undefined);
                      }}
                      onProceedWithAssumptions={() => {
                        const originalQuestion = clarifiedQuestion(messages, index);
                        const assumptions = (
                          message.metadata?.clarificationQuestions || []
                        )
                          .map((q) => q.assumption)
                          .join('; ');
                        onProceedWithAssumptions?.(originalQuestion, assumptions, isResearchMessage(message) ? 'deep_research' : undefined);
                      }}
                    />
                    )}
                    {message.role === 'assistant' &&
                      message.status === 'generating' &&
                      index === messages.length - 1 &&
                      !researchRun &&
                      streamEvents.length > 0 && (
                        // Early result tables; the final message replaces them
                        <StepResultPreview events={streamEvents} />
                      )}
                  </Box>
                );
              })}
              {(() => {
                // Next questions under the latest completed answer, just above the question box.
                const followUps = last?.metadata?.followUps;
                if (!onFollowUp || isStreaming || last?.role !== 'assistant' || last.status !== 'complete' || !followUps?.length) {
                  return null;
                }
                return <FollowUpSuggestions followUps={followUps} onSelect={onFollowUp} />;
              })()}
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

      {/* Outside the scrolling thread, which follows the end of the answer: always in view */}
      {showConnectionLost && (
        <Box sx={{ flex: 'none', px: CHAT_COLUMN_PX, pt: 1 }}>
          <ConnectionNotice sx={{ mb: 0, maxWidth: CHAT_COLUMN_MAX_WIDTH, mx: 'auto' }}>
            Your answer is still being written on Knecta. This page catches up by itself; nothing needs to be asked again.
          </ConnectionNotice>
        </Box>
      )}

      {chat && (
        <VerifiedQueryDialog
          open={verifyTarget !== null}
          title="Save as verified query"
          submitLabel="Save as verified"
          initial={verifyTarget?.initial ?? { question: '', sql: '', notes: '' }}
          onClose={() => setVerifyTarget(null)}
          semanticModelId={chat.ontology?.semanticModelId}
          onSubmit={async (values) => {
            await createVerifiedQuery(chat.ontologyId, {
              question: values.question,
              sql: values.sql,
              notes: values.notes || null,
              sourceMessageId: verifyTarget?.messageId ?? null,
              ...(values.sourceKey ? { sourceKey: values.sourceKey } : {}),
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
