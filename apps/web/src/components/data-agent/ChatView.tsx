import { useRef, useEffect, useState, useCallback } from 'react';
import {
  Box,
  Typography,
  IconButton,
  Chip,
  TextField,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Tooltip,
  Fade,
  Menu,
  MenuItem,
  ListItemIcon,
  ListItemText,
  Divider,
  Snackbar,
  Alert,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {
  Delete as DeleteIcon,
  Edit as EditIcon,
  Analytics as AnalyticsIcon,
  Share as ShareIcon,
  Tune as TuneIcon,
  Menu as MenuIcon,
  ChevronLeft as ChevronLeftIcon,
  KeyboardArrowDown as ArrowDownIcon,
  MoreVert as MoreVertIcon,
  AccountTree as AccountTreeIcon,
  TravelExplore as ResearchIcon,
} from '@mui/icons-material';
import { ChatMessage } from './ChatMessage';
import { AgentProgressFeed } from './AgentProgressFeed';
import { StepResultPreview } from './StepResultPreview';
import { FollowUpSuggestions } from './FollowUpSuggestions';
import { ResearchRunPanel, type AnswerNowState } from './ResearchRunPanel';
import { canInvestigateFurther, isResearchMessage, questionBefore } from './researchView';
import type { AgentMode, DataChat, DataChatMessage, DataAgentStreamEvent } from '../../types';
import { useConfirm } from '../../ui';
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
  /** `mode`: the mode of the message that asked (a Deep research clarification is answered in Deep research). */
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
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** "Investigate further" on a completed Standard data answer (DA4.16): resends its question in Deep research. Hidden without it. */
  onInvestigateFurther?: (question: string) => void;
  /** "Answer now" of the running Deep research answer (DA4.16). */
  onAnswerNow?: () => void;
  answerNowState?: AnswerNowState;
  /** "View queries" of a research finding (DA4.16): the Insights panel at that finding's queries. */
  onViewFindingQueries?: (messageId: string, findingId: string) => void;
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
  onFollowUp,
  selectedMessageId,
  onMessageSelect,
  onViewSql,
  sidebarOpen,
  onToggleSidebar,
  onInvestigateFurther,
  onAnswerNow,
  answerNowState,
  onViewFindingQueries,
}: ChatViewProps) {
  const theme = useTheme();
  const { hasPermission } = usePermissions();
  // Verified queries change answers for everyone on the ontology: ontologies:write only (DA2.15)
  const canVerify = hasPermission('ontologies:write');
  // The owner rates answers of their own chats (DA4.18); a benchmark trial chat takes no feedback.
  // `benchmarkId` comes with the chat from the API (all its columns) but is not on the web type.
  const isBenchmarkChat = Boolean((chat as (DataChat & { benchmarkId?: string | null }) | null)?.benchmarkId);
  const feedbackChatId = chat && !isBenchmarkChat && hasPermission('data_agent:write') ? chat.id : undefined;
  const [verifyTarget, setVerifyTarget] = useState<{ messageId: string; initial: VerifiedQueryFormValues } | null>(null);
  const [verifiedNotice, setVerifiedNotice] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [userScrolled, setUserScrolled] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState('');
  const confirm = useConfirm();
  // Below `sm` the header collapses Preferences, Share and Delete into one menu
  // and drops the ontology chip so the conversation title keeps its room.
  const isCompact = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const closeMore = () => setMoreAnchor(null);
  // Header buttons are 44 px touch targets on a phone (#357)
  const touch = { minWidth: { xs: 44, sm: 0 }, minHeight: { xs: 44, sm: 0 } };
  const runFromMenu = (action: () => void) => () => {
    closeMore();
    action();
  };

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

  const handleEditName = () => {
    if (chat) {
      setEditNameValue(chat.name);
      setIsEditingName(true);
    }
  };

  const handleSaveNameEdit = async () => {
    if (editNameValue.trim()) {
      await onRename(editNameValue.trim());
      setIsEditingName(false);
    }
  };

  const handleDeleteClick = async () => {
    const ok = await confirm({
      title: 'Delete conversation?',
      body: chat ? `“${chat.name}” and its messages will be deleted. This cannot be undone.` : 'This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (ok) await onDelete();
  };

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

  // The full title, plus the knowledge graph name (the chip is hidden on phones).
  const titleTooltip = chat.ontology ? `${chat.name} · ${chat.ontology.name}` : chat.name;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {/* Header */}
      <Box
        sx={{
          px: { xs: 1, sm: 2 },
          py: { xs: 0.5, sm: 1.5 },
          gap: 1,
          borderBottom: 1,
          borderColor: 'divider',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          bgcolor: 'background.paper',
          flexShrink: 0,
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: { xs: 0.5, sm: 1 }, flex: 1, minWidth: 0 }}>
          <IconButton
            size="small"
            onClick={onToggleSidebar}
            aria-label={sidebarOpen ? 'Hide conversations' : 'Show conversations'}
            sx={{ flexShrink: 0, ...touch }}
          >
            {sidebarOpen ? <ChevronLeftIcon /> : <MenuIcon />}
          </IconButton>
          <Tooltip title={titleTooltip} enterDelay={500}>
            <Typography
              variant="h6"
              data-testid="chat-title"
              sx={{
                // The title is the most important text: the chip (flexShrink 100)
                // gives way long before it, then it truncates with an ellipsis.
                // On a phone it wraps to two lines first (#357).
                flex: '0 1 auto',
                minWidth: '3rem',
                overflow: 'hidden',
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: { xs: 2, sm: 1 },
                overflowWrap: 'anywhere',
                lineHeight: { xs: 1.3, sm: 1.6 },
                fontSize: { xs: '1.05rem', sm: '1.25rem' },
                cursor: 'pointer',
                '&:hover': { color: 'primary.main' },
              }}
              onClick={handleEditName}
            >
              {chat.name}
            </Typography>
          </Tooltip>
          <IconButton size="small" onClick={handleEditName} aria-label="Rename conversation" sx={{ flexShrink: 0, ...touch }}>
            <EditIcon fontSize="small" />
          </IconButton>
          {chat.ontology && !isCompact && (
            <Tooltip title={chat.ontology.name}>
              <Chip
                label={chat.ontology.name}
                aria-label={`Knowledge graph: ${chat.ontology.name}`}
                size="small"
                variant="outlined"
                sx={{
                  ml: 1,
                  minWidth: 56,
                  flexShrink: 100,
                  maxWidth: { sm: 160, md: 220, lg: 280 },
                  '& .MuiChip-label': { overflow: 'hidden', textOverflow: 'ellipsis' },
                }}
              />
            </Tooltip>
          )}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: { xs: 0, sm: 0.5 }, flexShrink: 0 }}>
          {onOpenPreferences && !isCompact && (
            <Tooltip title="Agent Preferences">
              <IconButton onClick={onOpenPreferences} size="small" aria-label="Agent Preferences">
                <TuneIcon />
              </IconButton>
            </Tooltip>
          )}
          <IconButton
            onClick={onToggleInsightsPanel}
            color={insightsPanelOpen ? 'primary' : 'default'}
            title={insightsPanelOpen ? 'Hide insights' : 'Show insights'}
            aria-label={insightsPanelOpen ? 'Hide insights' : 'Show insights'}
            aria-expanded={insightsPanelOpen}
            size="small"
            sx={touch}
          >
            <AnalyticsIcon />
          </IconButton>
          {isCompact ? (
            <>
              <IconButton
                size="small"
                aria-label="More actions"
                aria-haspopup="menu"
                aria-controls={moreAnchor ? 'chat-more-actions' : undefined}
                aria-expanded={moreAnchor ? 'true' : undefined}
                onClick={(e) => setMoreAnchor(e.currentTarget)}
                sx={touch}
              >
                <MoreVertIcon />
              </IconButton>
              <Menu
                id="chat-more-actions"
                anchorEl={moreAnchor}
                open={Boolean(moreAnchor)}
                onClose={closeMore}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
              >
                {chat.ontology && (
                  <MenuItem disabled dense sx={{ maxWidth: 280 }}>
                    <ListItemIcon>
                      <AccountTreeIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText
                      primary={chat.ontology.name}
                      secondary="Knowledge graph"
                      primaryTypographyProps={{ noWrap: true, title: chat.ontology.name }}
                    />
                  </MenuItem>
                )}
                {chat.ontology && <Divider />}
                {onOpenPreferences && (
                  <MenuItem onClick={runFromMenu(onOpenPreferences)} aria-label="Agent Preferences">
                    <ListItemIcon>
                      <TuneIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText primary="Agent Preferences" />
                  </MenuItem>
                )}
                {onShare && (
                  <MenuItem onClick={runFromMenu(onShare)} aria-label="Share">
                    <ListItemIcon>
                      <ShareIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText primary="Share" />
                  </MenuItem>
                )}
                <MenuItem
                  onClick={runFromMenu(() => void handleDeleteClick())}
                  aria-label="Delete conversation"
                  sx={{ color: 'error.main' }}
                >
                  <ListItemIcon sx={{ color: 'error.main' }}>
                    <DeleteIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary="Delete conversation" />
                </MenuItem>
              </Menu>
            </>
          ) : (
            <>
              {onShare && (
                <Tooltip title="Share">
                  <IconButton onClick={onShare} size="small" aria-label="Share">
                    <ShareIcon />
                  </IconButton>
                </Tooltip>
              )}
              <IconButton onClick={() => void handleDeleteClick()} color="error" aria-label="Delete conversation">
                <DeleteIcon />
              </IconButton>
            </>
          )}
        </Box>
      </Box>

      {/* Messages */}
      <Box sx={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Box
          ref={containerRef}
          onScroll={handleScroll}
          sx={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            px: { xs: 2, sm: 3 },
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
            <Box sx={{ maxWidth: 900, mx: 'auto' }}>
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
                      />
                    )}
                    {feedEvents && !researchRun && (
                      <AgentProgressFeed
                        events={feedEvents}
                        isStreaming={isStreaming}
                        messageStatus={message.status}
                        totalMs={message.metadata?.durationMs ?? null}
                      />
                    )}
                    {/* While research runs, the panel above stands in for the typing dots */}
                    {!(researchLive && !message.content) && (
                    <ChatMessage
                      message={message}
                      isStreaming={isStreaming}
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
                        onClarificationAnswer?.(originalQuestion, response, isResearchMessage(message) ? 'deep_research' : undefined);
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
                const last = messages[messages.length - 1];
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

      {/* Edit Name Dialog */}
      <Dialog open={isEditingName} onClose={() => setIsEditingName(false)}>
        <DialogTitle>Rename Conversation</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            value={editNameValue}
            onChange={(e) => setEditNameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSaveNameEdit();
              } else if (e.key === 'Escape') {
                setIsEditingName(false);
              }
            }}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setIsEditingName(false)}>Cancel</Button>
          <Button
            variant="contained"
            onClick={handleSaveNameEdit}
            disabled={!editNameValue.trim()}
          >
            Save
          </Button>
        </DialogActions>
      </Dialog>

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
