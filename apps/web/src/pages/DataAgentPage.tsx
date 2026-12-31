import { useState, useEffect, useCallback, useRef } from 'react';
import { Box, useTheme, Drawer, useMediaQuery, Snackbar } from '@mui/material';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { ChatSidebar } from '../components/data-agent/ChatSidebar';
import { namesConnections } from '../components/data-agent/answerSources';
import { ConnectionNames } from '../components/data-agent/ConnectionNames';
import { useModelSources } from '../hooks/useModelSources';
import { ChatView } from '../components/data-agent/ChatView';
import { assumptionsAnswer, clarificationAnswer } from '../components/data-agent/clarificationReply';
import { ChatInput } from '../components/data-agent/ChatInput';
import { AgentInsightsPanel } from '../components/data-agent/AgentInsightsPanel';
import { PreferencesDialog } from '../components/data-agent/PreferencesDialog';
import { PreferenceSuggestionBanner } from '../components/data-agent/PreferenceSuggestionBanner';
import { ShareDialog } from '../components/data-agent/ShareDialog';
import { ModelNoticeBanner } from '../components/data-agent/ModelNoticeBanner';
import { firstUsable, platformDefault, storeLastModelId, webSearchSupported } from '../components/ask';
import { NoLlmProviderBanner } from '../components/data-agent/NoLlmProviderBanner';
import { OntologyAccessRemovedNotice, OntologyUnavailableNotice } from '../components/data-agent/OntologyUnavailableNotice';
import { AiBudgetNotice } from '../components/ai-usage/AiBudgetNotice';
import { ASK_AGAIN_TEXT } from '../components/ai-usage/budgetText';
import { FirstRun } from '../components/home/FirstRun';
import { useNotifications } from '../contexts/NotificationContext';
import { loadHomeSummary } from '../services/homeSummary';
import { useMyId } from '../components/access/useItemAccess';
import type { HomeOntology, HomeSetup } from '../types';
import { ChatsPage } from './ChatsPage';
import { useChatListPreference } from '../components/data-agent/chatListPreference';
import { readInsightsPrefs, useInsightsUserId, writeInsightsPrefs } from '../components/data-agent/insightsPrefs';
import { focusInsightsFinding, focusInsightsSql } from '../components/data-agent/insightsFocus';
import { useAiBudget } from '../hooks/useAiBudget';
import { useDataAgent } from '../hooks/useDataAgent';
import { useDataChat, type ChosenModel } from '../hooks/useDataChat';
import { useDataAgentFeatures } from '../hooks/useDataAgentFeatures';
import { useOwnChatLink } from '../hooks/useOwnChatLink';
import type { AgentMode } from '../types';
import { useAgentPreferences } from '../hooks/useAgentPreferences';
import { useLlmModels } from '../hooks/useLlmModels';
import { useUserSettings } from '../hooks/useUserSettings';
import { useActivityLogPreference } from '../hooks/useActivityLogPreference';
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
  const { chatId } = useParams<{ chatId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [insightsPanelOpen, setInsightsPanelOpen] = useState(false);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [preferencesDialogOpen, setPreferencesDialogOpen] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [autoSavedSnackbarOpen, setAutoSavedSnackbarOpen] = useState(false);
  const theme = useTheme();
  const isLargeScreen = useMediaQuery(theme.breakpoints.up('lg'));
  const isMediumScreen = useMediaQuery(theme.breakpoints.between('md', 'lg'));
  // From `md` up the chat list is a rail beside the thread; below it, `/agent` is the list.
  const hasRail = useMediaQuery(theme.breakpoints.up('md'), { noSsr: true });

  const { settings: userSettings, updateSettings: updateUserSettings } = useUserSettings();
  // The activity log under the line: open or closed is the user's choice (DA5.2)
  const [activityLogOpen, setActivityLogOpen] = useActivityLogPreference(userSettings, updateUserSettings);
  const { models, isLoading: modelsLoading, error: modelsError, noProvider, defaultWebSearch, refresh: refreshModels } = useLlmModels();
  const features = useDataAgentFeatures();
  const globalWebSearchEnabled = features?.webSearch?.enabled === true;
  // Diagnostics downloads (DIAG.6): only while the switch is on
  const diagnosticsFeatureEnabled = features?.diagnostics?.enabled === true;

  const {
    chats,
    isLoading: chatsLoading,
    error: chatsError,
    fetchChats,
    deleteChat,
    renameChat,
  } = useDataAgent();

  const {
    chat,
    messages,
    isLoading: chatLoading,
    isStreaming,
    connectionLost,
    streamEvents,
    preferenceSuggestions,
    autoSavedPreferences,
    error: chatError,
    ontologyUnavailable,
    ontologyDeleting,
    ontologyAccessRemoved,
    budgetRefusal,
    answersInProgress,
    loadChat,
    sendMessage,
    chosenModel,
    chooseModel,
    modelNotice,
    answerNow,
    answerNowState,
    toggleWebSearch,
    cancelStream,
    clearError,
    clearPreferenceSuggestions,
    clearAutoSavedPreferences,
  } = useDataChat();
  // The Insights panel's "Download diagnostics": not on a benchmark trial chat, whose routes answer 404.
  // `benchmarkId` comes with the chat from the API but is not on the web type.
  const diagnosticsEnabled =
    diagnosticsFeatureEnabled && Boolean(chat) && !(chat as (typeof chat & { benchmarkId?: string | null }) | null)?.benchmarkId;
  // Public links (ACC.8): the API says who can make one now; a link made before can always be revoked.
  const canMakeLink = features?.publicLinks?.enabled === true && chat?.ontologyAccess !== 'none' && !ontologyAccessRemoved;
  const hasLink = useOwnChatLink(chat?.id, features?.publicLinks !== undefined && !canMakeLink && !shareDialogOpen);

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

  // Auto-send the question asked on home (every chat starts there, epic #397), in the
  // mode chosen there (`initialMode`, Standard or Deep research; #348 accepts it) and, when
  // the server has to be told, with the model shown there (`initialModel`, #1394).
  useEffect(() => {
    const state = location.state as { initialQuestion?: string; initialMode?: AgentMode; initialModel?: ChosenModel } | null;
    const initialQuestion = state?.initialQuestion;
    if (!initialQuestion || !chatId || chat?.id !== chatId || messages.length > 0) return;
    const initialMode: AgentMode | undefined = state?.initialMode === 'deep_research' ? 'deep_research' : undefined;

    const initialModel = state?.initialModel;

    const timer = setTimeout(() => {
      if (initialModel) chooseModel(initialModel);
      sendMessage(initialQuestion, initialMode);
      // Clear navigation state to prevent re-sending
      navigate(location.pathname, { replace: true });
    }, 100);

    return () => clearTimeout(timer);
  }, [chat, chatId, messages.length, location.state, sendMessage, chooseModel, navigate, location.pathname]);

  // A model was taken away: the list on this page is older than that
  useEffect(() => {
    if (modelNotice) void refreshModels();
  }, [modelNotice, refreshModels]);
  // A choice that the list no longer has is no choice
  useEffect(() => {
    if (chosenModel && !modelsLoading && !modelsError && (models.length < 2 || !firstUsable(models, [chosenModel.id]))) chooseModel(null);
  }, [chosenModel, models, modelsLoading, modelsError, chooseModel]);
  const nextModelIds = [chosenModel?.id, chat?.model?.id, userSettings?.defaultModelId];
  const nextModel = firstUsable(models, nextModelIds) ?? platformDefault(models);
  const webSearchUnavailable = !webSearchSupported(models, nextModelIds, defaultWebSearch);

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

  // With no chat open: does the user have an ontology ready to ask? Read from the home
  // summary only (one request); while it loads nothing is shown in its place, and if it
  // fails the page falls back to the plain "pick a chat" state rather than blocking.
  // Not ready: home's first-run guidance is shown here too (#404), polled while a run is active.
  const [setupState, setSetupState] = useState<'loading' | 'ready' | 'nothing_shared' | 'not_ready' | 'unknown'>('loading');
  const [setup, setSetup] = useState<HomeSetup | null>(null);
  // The ontologies the Chats page offers as filter chips (the summary's ready ontologies).
  const [summaryOntologies, setSummaryOntologies] = useState<HomeOntology[] | null>(null);
  // The chat list beside a chat, hidden or shown. After the user's toggle the focus moves
  // to the button that undoes it (never on first load).
  const { chatListCollapsed, toggleChatListCollapsed } = useChatListPreference();
  const hideChatListButtonRef = useRef<HTMLButtonElement>(null);
  const showChatListButtonRef = useRef<HTMLButtonElement>(null);
  const chatListToggledByUser = useRef(false);
  const handleToggleChatList = useCallback(() => {
    chatListToggledByUser.current = true;
    toggleChatListCollapsed();
  }, [toggleChatListCollapsed]);
  useEffect(() => {
    if (!chatListToggledByUser.current) return;
    chatListToggledByUser.current = false;
    (chatListCollapsed ? showChatListButtonRef : hideChatListButtonRef).current?.focus();
  }, [chatListCollapsed]);

  const summaryRequest = useRef(0);
  const userId = useMyId();
  const refreshSummary = useCallback(async () => {
    const request = ++summaryRequest.current;
    try {
      const summary = await loadHomeSummary(userId, { join: request === 1 });
      if (request !== summaryRequest.current) return;
      setSetup(summary.setup);
      setSummaryOntologies(summary.ontologies);
      setSetupState(summary.state === 'ready' || summary.state === 'nothing_shared' ? summary.state : 'not_ready');
    } catch {
      // A failed poll keeps what is shown; a failed first read falls back to the plain state.
      if (request === summaryRequest.current) setSetupState((prev) => (prev === 'loading' ? 'unknown' : prev));
    }
  }, [userId]);
  useEffect(() => {
    if (chatId) return undefined;
    setSetupState('loading');
    void refreshSummary();
    return () => {
      // A response for an earlier visit to `/agent` is ignored.
      summaryRequest.current += 1;
    };
  }, [chatId, refreshSummary]);

  // The "Notify me" opt-in of the first-run guidance: when setup ends while the page is
  // open, a user who asked is told (as on home).
  const [notifyWhenReady, setNotifyWhenReady] = useState(false);
  const { notify, browserPermission } = useNotifications();
  const previousSetupState = useRef(setupState);
  useEffect(() => {
    const before = previousSetupState.current;
    previousSetupState.current = setupState;
    if (setupState === 'ready' && before === 'not_ready' && notifyWhenReady && browserPermission === 'granted') {
      void notify({
        title: 'Knecta is ready',
        body: 'Your first ontology is ready. You can ask your first question.',
        module: 'ontologies',
        severity: 'success',
        clickUrl: '/',
      });
    }
  }, [setupState, notifyWhenReady, browserPermission, notify]);

  const handleSelectChat = useCallback(
    (selectedChatId: string) => {
      navigate(`/agent/${selectedChatId}`);
    },
    [navigate],
  );

  const handleDeleteChat = useCallback(
    async (chatIdToDelete: string) => {
      await deleteChat(chatIdToDelete);
      // If we're currently viewing this chat, go back to the list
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
      sendMessage(clarificationAnswer(originalQuestion, clarification), mode);
    },
    [sendMessage],
  );

  const handleProceedWithAssumptions = useCallback(
    (originalQuestion: string, assumptions: string, mode?: AgentMode) => {
      sendMessage(assumptionsAnswer(originalQuestion, assumptions), mode);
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

  // The connections of the chat's model by name, read only when an answer names one (#649)
  const { nameOf: connectionNameOf } = useModelSources(chat?.ontology?.semanticModelId, namesConnections(messages));

  const noChatOpen = !chatId;
  // The chat list beside a chat can be hidden (from `md` up). With no chat open there is
  // no header to bring it back from, so it stays.
  const listHidden = hasRail && chatListCollapsed && !noChatOpen;
  const needsSetup = noChatOpen && setupState === 'not_ready';
  // `/agent` with no chat open is the Chats history page (#405), on every width, unless
  // no ontology is ready yet (first-run guidance instead). It is an ordinary padded page
  // that scrolls; a chat (and the first-run guidance beside the rail) renders edge to edge.
  const showHistory = noChatOpen && !needsSetup;
  // The person's daily AI budget (#998), where the page has a question box
  const { budget, reached: budgetReached, refresh: refreshBudget, refused: budgetRefused } = useAiBudget({ enabled: !showHistory });
  const writing = useRef(answersInProgress);
  useEffect(() => {
    const before = writing.current;
    writing.current = answersInProgress;
    if (answersInProgress < before) refreshBudget();
  }, [answersInProgress, refreshBudget]);
  const seenRefusal = useRef(budgetRefusal);
  useEffect(() => {
    if (!budgetRefusal || seenRefusal.current === budgetRefusal) return;
    seenRefusal.current = budgetRefusal;
    budgetRefused(budgetRefusal.details);
  }, [budgetRefusal, budgetRefused]);
  const noQuestions = ontologyUnavailable || ontologyAccessRemoved || budgetReached || noProvider;
  // The open chat knows of a refusal before the list is read again
  const listedChats = ontologyAccessRemoved ? chats.map((c) => (c.id === chatId ? { ...c, ontologyAccess: 'none' as const } : c)) : chats;
  useShellMainVariant(showHistory ? 'padded' : 'full-bleed');

  if (showHistory) {
    return (
      <Box data-testid="data-agent-page">
        <ChatsPage ontologies={summaryOntologies} nothingShared={setupState === 'nothing_shared'} />
      </Box>
    );
  }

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
      {/* The chat list: a rail from `md` up */}
      {hasRail && !listHidden && (
        <ChatSidebar
          chats={listedChats}
          activeChatId={chatId}
          onSelectChat={handleSelectChat}
          onDeleteChat={handleDeleteChat}
          onRenameChat={renameChat}
          isLoading={chatsLoading}
          onCollapse={noChatOpen ? undefined : handleToggleChatList}
          collapseButtonRef={hideChatListButtonRef}
        />
      )}

      {/* Main content area */}
      <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        {/* Error alerts */}
        <Box sx={{ flex: 'none', px: 2, pt: 2, '&:empty': { display: 'none' } }}>
          <ErrorBanner error={chatsError} />
          <ErrorBanner error={chatError} onClose={clearError} />
          <NoLlmProviderBanner noProvider={noProvider} />
        </Box>

        {/* Content */}
        {noChatOpen ? (
          needsSetup ? (
            <Box data-testid="agent-setup" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: { xs: 2, sm: 3 } }}>
              <FirstRun
                setup={setup}
                budget={budget}
                welcomeLine="Chats ask an ontology that is ready."
                onRefresh={refreshSummary}
                notifyWhenReady={notifyWhenReady}
                onNotifyWhenReadyChange={setNotifyWhenReady}
              />
            </Box>
          ) : null
        ) : (
          <ConnectionNames nameOf={connectionNameOf}>
            <ChatView
              chat={chat}
              messages={messages}
              streamEvents={streamEvents}
              isStreaming={isStreaming}
              connectionLost={connectionLost}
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
              onShare={canMakeLink || hasLink ? () => setShareDialogOpen(true) : undefined}
              ontologyAccessRemoved={ontologyAccessRemoved}
              onFollowUp={noQuestions ? undefined : (question) => sendMessage(question)}
              onInvestigateFurther={noQuestions ? undefined : handleInvestigateFurther}
              onAnswerNow={answerNow}
              answerNowState={answerNowState}
              onViewFindingQueries={handleViewFindingQueries}
              chatListCollapsed={listHidden}
              onShowChatList={listHidden ? handleToggleChatList : undefined}
              showChatListButtonRef={showChatListButtonRef}
              onStop={cancelStream}
              activityLogOpen={activityLogOpen}
              onActivityLogOpenChange={setActivityLogOpen}
              diagnosticsEnabled={diagnosticsFeatureEnabled}
              // Only a stated "off" hides it: an older API does not say.
              feedbackEnabled={features?.feedback?.enabled !== false}
              usageRecorded={features?.usage?.enabled === true}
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
              {chat && ontologyUnavailable && !ontologyAccessRemoved && <OntologyUnavailableNotice ontologyName={chat.ontology?.name} deleting={ontologyDeleting} />}
              {!ontologyAccessRemoved && <AiBudgetNotice budget={budget} sx={{ mx: 2, mb: 1 }} />}
              {!ontologyAccessRemoved && <ModelNoticeBanner notice={modelNotice} />}
              {ontologyAccessRemoved && <OntologyAccessRemovedNotice />}
              {/* An answer that is still being written can be stopped */}
              {(!ontologyAccessRemoved || isStreaming) && <ChatInput
                onSend={sendMessage}
                returnedQuestion={budgetRefusal}
                isStreaming={isStreaming}
                disabled={chatLoading || !chat || noQuestions}
                disabledReason={budgetReached && !ontologyUnavailable && !noProvider ? ASK_AGAIN_TEXT : undefined}
                webSearchEnabled={chat?.webSearchEnabled !== false}
                onToggleWebSearch={toggleWebSearch}
                globalWebSearchEnabled={globalWebSearchEnabled}
                webSearchUnavailable={webSearchUnavailable}
                onStop={cancelStream}
                ontologyId={chat?.ontologyId}
                ontologyName={chat?.ontology?.name}
                models={{
                  models,
                  selectedId: nextModel?.id ?? null,
                  onChange: ({ id, name }) => {
                    chooseModel({ id, name });
                    storeLastModelId(id);
                  },
                }}
              />}
            </Box>
          </ConnectionNames>
        )}
      </Box>

      {/* Right Pane - Agent Insights */}
      {!noChatOpen && isLargeScreen && insightsPanelOpen && (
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
          <ConnectionNames nameOf={connectionNameOf}>
            <AgentInsightsPanel
              messages={messages}
              streamEvents={streamEvents}
              isStreaming={isStreaming}
              selectedMessageId={selectedMessageId ?? undefined}
              chatId={chatId}
              diagnosticsEnabled={diagnosticsEnabled}
              onClose={() => setInsightsOpenByUser(false)}
            />
          </ConnectionNames>
        </Box>
      )}
      {!noChatOpen && !isLargeScreen && (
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
          <ConnectionNames nameOf={connectionNameOf}>
            <AgentInsightsPanel
              messages={messages}
              streamEvents={streamEvents}
              isStreaming={isStreaming}
              selectedMessageId={selectedMessageId ?? undefined}
              chatId={chatId}
              diagnosticsEnabled={diagnosticsEnabled}
              onClose={() => setInsightsOpenByUser(false)}
            />
          </ConnectionNames>
        </Drawer>
      )}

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
          canCreate={canMakeLink}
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
