import { useState, useEffect, useCallback } from 'react';
import { Box, useTheme, Drawer, useMediaQuery, Snackbar } from '@mui/material';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { ChatSidebar } from '../components/data-agent/ChatSidebar';
import { ChatView } from '../components/data-agent/ChatView';
import { ChatInput } from '../components/data-agent/ChatInput';
import { WelcomeScreen } from '../components/data-agent/WelcomeScreen';
import { NewChatDialog } from '../components/data-agent/NewChatDialog';
import { AgentInsightsPanel } from '../components/data-agent/AgentInsightsPanel';
import { PreferencesDialog } from '../components/data-agent/PreferencesDialog';
import { PreferenceSuggestionBanner } from '../components/data-agent/PreferenceSuggestionBanner';
import { ShareDialog } from '../components/data-agent/ShareDialog';
import { NoLlmProviderBanner } from '../components/data-agent/NoLlmProviderBanner';
import { OntologyUnavailableNotice } from '../components/data-agent/OntologyUnavailableNotice';
import { readInsightsPrefs, useInsightsUserId, writeInsightsPrefs } from '../components/data-agent/insightsPrefs';
import { focusInsightsFinding, focusInsightsSql } from '../components/data-agent/insightsFocus';
import { useDataAgent } from '../hooks/useDataAgent';
import { useDataChat } from '../hooks/useDataChat';
import { useDataAgentFeatures } from '../hooks/useDataAgentFeatures';
import type { AgentMode } from '../types';
import { useAgentPreferences } from '../hooks/useAgentPreferences';
import { useLlmProviders } from '../hooks/useLlmProviders';
import { useUserSettings } from '../hooks/useUserSettings';
import { useSystemSettings } from '../hooks/useSystemSettings';
import { useShellMainVariant } from '../components/shell';
import { APP_BAR_HEIGHT, BOTTOM_BAR_HEIGHT, SAFE_AREA_BOTTOM, ErrorBanner } from '../ui';

/**
 * The shell's top bar on a phone: the theme's toolbar height plus the bar's
 * 1 px bottom border (from `sm` up the theme gives that pixel back, so
 * `APP_BAR_HEIGHT` already includes it there).
 */
function phoneAppBarHeight(toolbarMinHeight: unknown): string {
  // MUI's phone toolbar and the bottom bar are both 56 px; the theme always sets the former.
  const toolbar = typeof toolbarMinHeight === 'number' ? toolbarMinHeight : BOTTOM_BAR_HEIGHT;
  return `${toolbar + 1}px`;
}

export default function DataAgentPage() {
  // A chat renders edge to edge: no shell padding, and only the thread scrolls.
  useShellMainVariant('full-bleed');
  const { chatId } = useParams<{ chatId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [newChatDialogOpen, setNewChatDialogOpen] = useState(false);
  const [insightsPanelOpen, setInsightsPanelOpen] = useState(false);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [preferencesDialogOpen, setPreferencesDialogOpen] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [autoSavedSnackbarOpen, setAutoSavedSnackbarOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const theme = useTheme();
  const isLargeScreen = useMediaQuery(theme.breakpoints.up('lg'));
  const isMediumScreen = useMediaQuery(theme.breakpoints.between('md', 'lg'));
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));

  const { settings: userSettings } = useUserSettings();
  const {
    providers,
    defaultProvider,
    isLoading: providersLoading,
    error: providersError,
  } = useLlmProviders(userSettings?.defaultProvider);
  const { settings: systemSettings } = useSystemSettings();
  const globalWebSearchEnabled = systemSettings?.features?.webSearchEnabled === true;
  // Deep research (DA4.16): the mode control and "Investigate further" only while it is on
  const features = useDataAgentFeatures();
  const researchEnabled = features?.research?.enabled === true;

  const {
    chats,
    isLoading: chatsLoading,
    error: chatsError,
    fetchChats,
    createChat,
    deleteChat,
    renameChat,
  } = useDataAgent();

  const {
    chat,
    messages,
    isLoading: chatLoading,
    isStreaming,
    streamEvents,
    preferenceSuggestions,
    autoSavedPreferences,
    error: chatError,
    ontologyUnavailable,
    loadChat,
    sendMessage,
    answerNow,
    answerNowState,
    toggleWebSearch,
    cancelStream,
    clearError,
    clearPreferenceSuggestions,
    clearAutoSavedPreferences,
  } = useDataChat();

  const {
    preferences,
    isLoading: prefsLoading,
    fetchPreferences,
    addPreference,
    editPreference,
    removePreference,
    clearAll: clearPreferences,
  } = useAgentPreferences();

  // Fetch chats on mount
  useEffect(() => {
    fetchChats();
  }, [fetchChats]);

  // Load chat when chatId changes
  useEffect(() => {
    if (chatId) {
      loadChat(chatId);
    }
  }, [chatId, loadChat]);

  // Auto-send initial question from home page hero
  useEffect(() => {
    const initialQuestion = (location.state as { initialQuestion?: string })?.initialQuestion;
    if (!initialQuestion || !chatId || !chat || messages.length > 0) return;

    const timer = setTimeout(() => {
      sendMessage(initialQuestion);
      // Clear navigation state to prevent re-sending
      navigate(location.pathname, { replace: true });
    }, 100);

    return () => clearTimeout(timer);
  }, [chat, chatId, messages.length, location.state, sendMessage, navigate, location.pathname]);

  // Load preferences when chat's ontology is available
  useEffect(() => {
    if (chat?.ontologyId) {
      fetchPreferences(chat.ontologyId);
    }
  }, [chat?.ontologyId, fetchPreferences]);

  // Show snackbar when preferences are auto-saved
  useEffect(() => {
    if (autoSavedPreferences.length > 0) {
      setAutoSavedSnackbarOpen(true);
      // Also refresh the preferences list so dialog stays up-to-date
      if (chat?.ontologyId) {
        fetchPreferences(chat.ontologyId);
      }
    }
  }, [autoSavedPreferences, chat?.ontologyId, fetchPreferences]);

  const handleNewChat = useCallback(() => {
    setNewChatDialogOpen(true);
  }, []);

  const handleOntologySelect = useCallback(
    async (ontologyId: string, ontologyName: string, initialQuestion?: string) => {
      try {
        const timestamp = new Date().toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        });
        const chatName = `${ontologyName} Chat ${timestamp}`;

        const newChat = await createChat({
          name: chatName,
          ontologyId,
          llmProvider: defaultProvider,
        });

        // A starter question (DA4.22) is sent by the initial-question effect above,
        // through the normal send path, once the new chat has loaded.
        navigate(`/agent/${newChat.id}`, initialQuestion ? { state: { initialQuestion } } : undefined);

        if (isMobile) {
          setSidebarOpen(false);
        }
      } catch (err) {
        console.error('Failed to create chat:', err);
      }
    },
    [createChat, navigate, defaultProvider, isMobile],
  );

  const handleChatCreated = useCallback(
    async (_tempId: string, ontologyId: string, name: string, llmProvider?: string | null) => {
      try {
        const newChat = await createChat({ name, ontologyId, llmProvider: llmProvider || defaultProvider });
        navigate(`/agent/${newChat.id}`);

        // Close sidebar on mobile after creating chat
        if (isMobile) {
          setSidebarOpen(false);
        }
      } catch (err) {
        // Error is already handled by useDataAgent
        console.error('Failed to create chat:', err);
      }
    },
    [createChat, navigate, defaultProvider, isMobile],
  );

  const handleSelectChat = useCallback(
    (selectedChatId: string) => {
      navigate(`/agent/${selectedChatId}`);
      // Close sidebar on mobile when selecting a chat
      if (isMobile) {
        setSidebarOpen(false);
      }
    },
    [navigate, isMobile],
  );

  const handleDeleteChat = useCallback(
    async (chatIdToDelete: string) => {
      await deleteChat(chatIdToDelete);
      // If we're currently viewing this chat, navigate to welcome
      if (chatId === chatIdToDelete) {
        navigate('/agent');
      }
    },
    [deleteChat, chatId, navigate],
  );

  const handleRenameCurrentChat = useCallback(
    async (name: string) => {
      if (chatId) {
        await renameChat(chatId, name);
      }
    },
    [chatId, renameChat],
  );

  const handleDeleteCurrentChat = useCallback(async () => {
    if (chatId) {
      await deleteChat(chatId);
      navigate('/agent');
    }
  }, [chatId, deleteChat, navigate]);

  const handleClarificationAnswer = useCallback(
    (originalQuestion: string, clarification: string, mode?: AgentMode) => {
      // A Deep research clarification is answered in Deep research again (DA4.15)
      sendMessage(`${originalQuestion}\n\nClarification: ${clarification}`, mode);
    },
    [sendMessage],
  );

  const handleProceedWithAssumptions = useCallback(
    (originalQuestion: string, assumptions: string, mode?: AgentMode) => {
      sendMessage(
        `${originalQuestion}\n\nProceed with these assumptions: ${assumptions}`,
        mode,
      );
    },
    [sendMessage],
  );

  const handleAcceptSuggestion = useCallback(
    async (key: string, value: string, source?: 'auto_captured' | 'auto_assumed') => {
      await addPreference({
        ontologyId: chat?.ontologyId ?? null,
        key,
        value,
        source: source ?? 'auto_captured',
      });
      // Remove this suggestion from the list
      clearPreferenceSuggestions();
    },
    [addPreference, chat?.ontologyId, clearPreferenceSuggestions],
  );

  const handleMessageSelect = useCallback((messageId: string) => {
    setSelectedMessageId(messageId);
    if (!insightsPanelOpen) {
      setInsightsPanelOpen(true);
    }
  }, [insightsPanelOpen]);

  // "View SQL" on an answer card (DA4.21): the panel for that message, at its SQL section
  const [sqlFocusRequest, setSqlFocusRequest] = useState(0);
  const handleViewSql = useCallback((messageId: string) => {
    setSelectedMessageId(messageId);
    setInsightsPanelOpen(true);
    setSqlFocusRequest((n) => n + 1);
  }, []);
  useEffect(() => {
    if (sqlFocusRequest === 0) return undefined;
    return focusInsightsSql();
  }, [sqlFocusRequest]);

  // "View queries" of a research finding (DA4.16): the panel at that finding's group of queries
  const [findingFocus, setFindingFocus] = useState<{ findingId: string; n: number } | null>(null);
  const handleViewFindingQueries = useCallback((messageId: string, findingId: string) => {
    setSelectedMessageId(messageId);
    setInsightsPanelOpen(true);
    setFindingFocus((prev) => ({ findingId, n: (prev?.n ?? 0) + 1 }));
  }, []);
  useEffect(() => {
    if (!findingFocus) return undefined;
    return focusInsightsFinding(findingFocus.findingId);
  }, [findingFocus]);

  const handleInvestigateFurther = useCallback(
    (question: string) => {
      sendMessage(question, 'deep_research');
    },
    [sendMessage],
  );

  // The panel opens as the user last left it (#357), on large screens only: on
  // a smaller screen it is a sheet over the chat, so it starts closed.
  const insightsUserId = useInsightsUserId();
  const savedPanelOpen = readInsightsPrefs(insightsUserId).panelOpen;
  useEffect(() => {
    if (isLargeScreen && savedPanelOpen !== undefined) setInsightsPanelOpen(savedPanelOpen);
    // Read once per user and screen size; later changes are the user's own clicks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLargeScreen, insightsUserId]);

  /** Opens or closes the panel at the user's request, and remembers it. */
  const setInsightsOpenByUser = useCallback(
    (open: boolean) => {
      setInsightsPanelOpen(open);
      writeInsightsPrefs(insightsUserId, { panelOpen: open });
    },
    [insightsUserId],
  );

  // Auto-open insights panel when streaming starts (large screens only), unless
  // the user chose to keep it closed
  useEffect(() => {
    if (isStreaming && isLargeScreen) {
      if (savedPanelOpen !== false) setInsightsPanelOpen(true);
      setSelectedMessageId(null); // Reset to latest during streaming
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStreaming, isLargeScreen]);

  // Auto-close sidebar on mobile
  useEffect(() => {
    if (isMobile) {
      setSidebarOpen(false);
    }
  }, [isMobile]);

  const showWelcome = !chatId;

  return (
    <Box
      data-testid="data-agent-page"
      sx={{
        display: 'flex',
        // Fills <main> exactly, so the window never scrolls: the window less the
        // top bar (and, on a phone, the fixed bottom bar and the safe area).
        height: {
          xs: `calc(100dvh - ${phoneAppBarHeight(theme.mixins.toolbar.minHeight)} - ${BOTTOM_BAR_HEIGHT}px - ${SAFE_AREA_BOTTOM})`,
          sm: `calc(100dvh - ${APP_BAR_HEIGHT}px)`,
        },
        flex: 'none',
        minHeight: 0,
        minWidth: 0,
        overflow: 'hidden',
        // <main> keeps its bottom padding under a full-bleed page (it clears the
        // phone's bottom bar); the chat takes back the part the bar does not need.
        mb: -3,
      }}
    >
      {/* Sidebar */}
      <ChatSidebar
        chats={chats}
        activeChatId={chatId}
        onNewChat={handleNewChat}
        onSelectChat={handleSelectChat}
        onDeleteChat={handleDeleteChat}
        onRenameChat={renameChat}
        isLoading={chatsLoading}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      {/* Main content area */}
      <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        {/* Error alerts */}
        <Box sx={{ flex: 'none', px: 2, pt: 2, '&:empty': { display: 'none' } }}>
          <ErrorBanner error={chatsError} />
          <ErrorBanner error={chatError} onClose={clearError} />
          <NoLlmProviderBanner
            isLoading={providersLoading}
            error={providersError}
            providerCount={providers.length}
          />
        </Box>

        {/* Content */}
        {showWelcome ? (
          <WelcomeScreen onOntologySelect={handleOntologySelect} />
        ) : (
          <>
            <ChatView
              chat={chat}
              messages={messages}
              streamEvents={streamEvents}
              isStreaming={isStreaming}
              onRename={handleRenameCurrentChat}
              onDelete={handleDeleteCurrentChat}
              insightsPanelOpen={insightsPanelOpen}
              onToggleInsightsPanel={() => setInsightsOpenByUser(!insightsPanelOpen)}
              selectedMessageId={selectedMessageId ?? undefined}
              onMessageSelect={handleMessageSelect}
              onViewSql={handleViewSql}
              onClarificationAnswer={handleClarificationAnswer}
              onProceedWithAssumptions={handleProceedWithAssumptions}
              onOpenPreferences={() => setPreferencesDialogOpen(true)}
              onShare={() => setShareDialogOpen(true)}
              onFollowUp={ontologyUnavailable ? undefined : (question) => sendMessage(question)}
              onInvestigateFurther={researchEnabled && !ontologyUnavailable ? handleInvestigateFurther : undefined}
              onAnswerNow={answerNow}
              answerNowState={answerNowState}
              onViewFindingQueries={handleViewFindingQueries}
              sidebarOpen={sidebarOpen}
              onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
            />
            {/* Input area - pinned to the bottom, under the thread (which alone scrolls) */}
            <Box sx={{ flex: 'none' }}>
              {preferenceSuggestions.length > 0 && (
                <PreferenceSuggestionBanner
                  suggestions={preferenceSuggestions}
                  onAccept={handleAcceptSuggestion}
                  onDismiss={clearPreferenceSuggestions}
                />
              )}
              {chat && ontologyUnavailable && <OntologyUnavailableNotice ontologyName={chat.ontology?.name} />}
              <ChatInput
                onSend={sendMessage}
                isStreaming={isStreaming}
                disabled={chatLoading || !chat || ontologyUnavailable}
                webSearchEnabled={chat?.webSearchEnabled === true}
                onToggleWebSearch={toggleWebSearch}
                globalWebSearchEnabled={globalWebSearchEnabled}
                onStop={cancelStream}
                researchAvailable={researchEnabled}
              />
            </Box>
          </>
        )}
      </Box>

      {/* Right Pane - Agent Insights */}
      {!showWelcome && isLargeScreen && insightsPanelOpen && (
        <Box
          data-insights-panel
          sx={{
            width: 360,
            flexShrink: 0,
            borderLeft: 1,
            borderColor: 'divider',
            minHeight: 0,
            overflow: 'hidden',
          }}
        >
          <AgentInsightsPanel
            messages={messages}
            streamEvents={streamEvents}
            isStreaming={isStreaming}
            selectedMessageId={selectedMessageId ?? undefined}
            chatId={chatId}
            onClose={() => setInsightsOpenByUser(false)}
          />
        </Box>
      )}
      {!showWelcome && !isLargeScreen && (
        <Drawer
          anchor="right"
          open={insightsPanelOpen}
          onClose={() => setInsightsOpenByUser(false)}
          PaperProps={{
            // A phone gets a full-height sheet over the whole screen, with its own close button
            sx: { width: isMediumScreen ? 360 : '100vw', maxWidth: '100vw', height: '100%' },
            role: 'dialog',
            'aria-modal': true,
            'aria-label': 'Insights',
            // Found by "View SQL" (DA4.21, insightsFocus.ts)
            ...({ 'data-insights-panel': true } as object),
          }}
        >
          <AgentInsightsPanel
            messages={messages}
            streamEvents={streamEvents}
            isStreaming={isStreaming}
            selectedMessageId={selectedMessageId ?? undefined}
            chatId={chatId}
            onClose={() => setInsightsOpenByUser(false)}
          />
        </Drawer>
      )}

      {/* New Chat Dialog */}
      <NewChatDialog
        open={newChatDialogOpen}
        onClose={() => setNewChatDialogOpen(false)}
        onCreated={handleChatCreated}
        providers={providers}
        defaultProvider={defaultProvider}
      />

      {/* Preferences Dialog */}
      <PreferencesDialog
        open={preferencesDialogOpen}
        onClose={() => setPreferencesDialogOpen(false)}
        ontologyId={chat?.ontologyId ?? undefined}
        ontologyName={chat?.ontology?.name}
        preferences={preferences}
        onAdd={addPreference}
        onEdit={editPreference}
        onDelete={removePreference}
        onClearAll={clearPreferences}
        isLoading={prefsLoading}
      />

      {/* Share Dialog */}
      {chat && (
        <ShareDialog
          open={shareDialogOpen}
          onClose={() => setShareDialogOpen(false)}
          chatId={chat.id}
          chatName={chat.name}
        />
      )}

      {/* Auto-saved preferences snackbar */}
      <Snackbar
        open={autoSavedSnackbarOpen}
        autoHideDuration={4000}
        onClose={() => {
          setAutoSavedSnackbarOpen(false);
          clearAutoSavedPreferences();
        }}
        message={`${autoSavedPreferences.length} preference${autoSavedPreferences.length !== 1 ? 's' : ''} auto-saved`}
      />
    </Box>
  );
}
