import { useEffect, useRef, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { Box, Button, Paper, Skeleton, Stack, Typography } from '@mui/material';
import { useMayCreateConnections } from '../components/access/useItemAccess';
import { useAuth } from '../contexts/AuthContext';
import { createDataChat } from '../services/api';
import { TOKEN_BUDGET_EXCEEDED, hasErrorCode } from '../services/errorCodes';
import { useAiBudget } from '../hooks/useAiBudget';
import { useHomeSummary } from '../hooks/useHomeSummary';
import { useLlmModels } from '../hooks/useLlmModels';
import { useUserSettings } from '../hooks/useUserSettings';
import { usePermissions } from '../hooks/usePermissions';
import { useNotifications } from '../contexts/NotificationContext';
import type { HomeSectionName } from '../types';
import { AskComposer, modelOfNewChat, readLastModelId, storeLastModelId, type AskMode, type AskSubmission } from '../components/ask';
import { AiBudgetNotice } from '../components/ai-usage/AiBudgetNotice';
import { ASK_AGAIN_TEXT } from '../components/ai-usage/budgetText';
import { FirstRun } from '../components/home/FirstRun';
import { RecentChats } from '../components/home/RecentChats';
import { NothingShared } from '../components/home/NothingShared';
import { AttentionList } from '../components/home/AttentionList';
import { OntologyStatusLine } from '../components/home/OntologyStatusLine';
import { StarterQuestions } from '../components/home/StarterQuestions';
import { YourDataFooter } from '../components/home/YourDataFooter';
import { SectionLoadError } from '../components/home/HomeSection';
import { LLM_PROVIDERS_ADMIN_PATH } from '../components/data-agent/NoLlmProviderBanner';
import { ErrorBanner, ListSkeleton, PageContainer, useBreakpoint, useDisplayTimeZone } from '../ui';
import { wallClock } from '../ui/timeZone';

/** Where home remembers the data the user last chose to ask. */
export const HOME_ONTOLOGY_STORAGE_KEY = 'knecta.home.ontologyId';

/** The answer modes a question can be asked in; Standard is preselected. */
const ASK_MODES: AskMode[] = ['standard', 'deep_research'];

/** Home's column: one left edge, at most 860 px. */
const COLUMN_MAX_WIDTH = 860;

/**
 * The grid of the two lower sections ("Pick up where you left off", "Needs your attention").
 *
 * A CSS grid with a gap, not an MUI `Grid container`: the container compensates its item
 * padding with negative margins, and the `Stack` it sits in resets the margins of its
 * children, which left the sections 16-24 px to the right of the column and past its edge.
 * One column below `md`, `columns` equal columns from `md`.
 */
const sectionGridSx = (columns: 1 | 2) => ({
  display: 'grid',
  gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: `repeat(${columns}, minmax(0, 1fr))` },
  gap: { xs: 2, sm: 3 },
  minWidth: 0,
});

/** "Good morning" / "Good afternoon" / "Good evening", from the hour of the display zone. */
function greeting(timeZone: string, now: Date = new Date()): string {
  const { hour } = wallClock(now, timeZone);
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** The first name the user goes by: their display name's first word, else the start of their email. */
function firstName(displayName: string | null | undefined, email: string | undefined): string | null {
  const name = displayName?.trim().split(/\s+/)[0];
  if (name) return name;
  const local = email?.split('@')[0];
  return local || null;
}

function readStoredOntologyId(): string | null {
  try {
    return window.localStorage.getItem(HOME_ONTOLOGY_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** The ontology home asks from now on. */
export function storeOntologyId(id: string): void {
  try {
    window.localStorage.setItem(HOME_ONTOLOGY_STORAGE_KEY, id);
  } catch {
    // Storage unavailable (private mode): the choice lasts for this visit only.
  }
}

export default function HomePage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { hasPermission } = usePermissions();
  const { isPhone } = useBreakpoint();
  const { summary, isLoading, error, refresh } = useHomeSummary();
  const { settings } = useUserSettings();
  const { models, noProvider } = useLlmModels();
  const [chosenModelId, setChosenModelId] = useState<string | null>(null);
  const [lastModelId] = useState(readLastModelId);

  const [question, setQuestion] = useState('');
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [chosenOntologyId, setChosenOntologyId] = useState<string | null>(readStoredOntologyId);
  // The first-run opt-in lives here so it survives the switch to the ready home.
  const [notifyWhenReady, setNotifyWhenReady] = useState(false);
  const { notify, browserPermission } = useNotifications();
  const previousState = useRef(summary?.state);

  // Setup ended while the page was open: the ready home renders without a reload,
  // and a user who asked to be notified is told (the channel shows it only when the tab is hidden).
  useEffect(() => {
    const before = previousState.current;
    previousState.current = summary?.state;
    if (summary?.state === 'ready' && before && before !== 'ready' && notifyWhenReady && browserPermission === 'granted') {
      void notify({
        title: 'Knecta is ready',
        body: 'Your first ontology is ready. You can ask your first question.',
        module: 'ontologies',
        severity: 'success',
        clickUrl: '/',
      });
    }
  }, [summary?.state, notifyWhenReady, browserPermission, notify]);

  const { budget, reached: budgetReached, refused: budgetRefused } = useAiBudget();

  const name = firstName(user?.displayName, user?.email);
  const timeZone = useDisplayTimeZone();
  const greetingLine = name ? `${greeting(timeZone)}, ${name}` : greeting(timeZone);
  const retry = () => void refresh();

  const canAddConnections = useMayCreateConnections(summary?.canCreateConnections);

  // --- Nothing shared (docs/specs/ACCESS-CONTROL.md §10) ----------------------
  if (summary?.state === 'nothing_shared') {
    return (
      <PageContainer>
        <Stack spacing={{ xs: 2, sm: 3 }} sx={{ maxWidth: COLUMN_MAX_WIDTH, minWidth: 0 }}>
          <Typography variant="h4" component="h1" sx={{ overflowWrap: 'anywhere' }}>
            {greetingLine}
          </Typography>
          <ErrorBanner error={error} onRetry={retry} />
          <Paper variant="outlined">
            <NothingShared />
          </Paper>
          {/* Chats of before stay readable */}
          {!!summary.recentChats?.length && <RecentChats chats={summary.recentChats} max={isPhone ? 2 : 3} />}
        </Stack>
      </PageContainer>
    );
  }

  // --- First run or setup (epic #397 §3.3) -----------------------------------
  if (summary && summary.state !== 'ready') {
    return (
      <PageContainer>
        <Stack spacing={{ xs: 2, sm: 3 }}>
          <ErrorBanner error={error} onRetry={retry} />
          <FirstRun
            setup={summary.setup}
            budget={budget}
            welcomeLine={name ? `Welcome, ${name}` : 'Welcome'}
            onRefresh={refresh}
            notifyWhenReady={notifyWhenReady}
            onNotifyWhenReadyChange={setNotifyWhenReady}
          />
        </Stack>
      </PageContainer>
    );
  }

  // --- Ready to ask ---------------------------------------------------------
  const failed = (section: HomeSectionName) => summary?.sectionErrors.includes(section) ?? false;

  // Only ontologies the summary offers can be chosen: one switched off for the
  // Data Agent is never in the list, so a stored id for it falls back.
  const ontologies = summary?.ontologies ?? [];
  const offered = (id: string | null) => id !== null && ontologies.some((o) => o.id === id);
  const selectedId = offered(chosenOntologyId)
    ? chosenOntologyId
    : offered(summary?.defaultOntologyId ?? null)
      ? summary!.defaultOntologyId
      : (ontologies[0]?.id ?? null);
  const selected = ontologies.find((o) => o.id === selectedId) ?? null;

  const handleOntologyChange = (id: string) => {
    setChosenOntologyId(id);
    storeOntologyId(id);
  };

  const canManageProviders = hasPermission('llm_providers:write');
  let disabledReason: string | undefined;
  if (noProvider) {
    disabledReason = canManageProviders
      ? 'No AI provider is configured. The Data Agent needs one to answer questions.'
      : 'No AI provider is configured. The Data Agent needs one to answer questions. Ask an administrator to add one.';
  } else if (summary && ontologies.length === 0) {
    disabledReason = failed('ontologies')
      ? 'The data you can ask could not be loaded.'
      : 'No data is available to ask yet.';
  } else if (budgetReached) {
    disabledReason = ASK_AGAIN_TEXT;
  }

  // A starter question fills the composer and focuses it; it is never sent for the user.
  const handleChooseStarter = (text: string) => {
    setQuestion(text);
    const input = composerInputRef.current;
    if (input) {
      input.focus();
      // The caret after the text, ready to edit or send.
      requestAnimationFrame(() => input.setSelectionRange?.(text.length, text.length));
    }
  };

  const { model, send } = modelOfNewChat(models, { chosenId: chosenModelId, ownDefaultId: settings?.defaultModelId, lastUsedId: lastModelId });

  const handleAsk = async ({ text, ontologyId, mode }: AskSubmission) => {
    // A failure is thrown on to the composer, which shows it with "Try again" and keeps the text.
    try {
      const chat = await createDataChat({
        name: text.slice(0, 60),
        ontologyId,
      });
      storeOntologyId(ontologyId);
      navigate(`/agent/${chat.id}`, {
        state: {
          initialQuestion: text,
          initialMode: mode,
          ...(model && send ? { initialModel: { id: model.id, name: model.name } } : {}),
        },
      });
    } catch (err) {
      if (!hasErrorCode(err, TOKEN_BUDGET_EXCEEDED)) throw err;
      budgetRefused((err as { details?: unknown }).details);
      return false;
    }
    return undefined;
  };

  const showAttention = failed('attention') || (summary?.attention?.length ?? 0) > 0;
  const loadingFirst = isLoading && !summary;

  return (
    <PageContainer>
      <Box sx={{ maxWidth: COLUMN_MAX_WIDTH, minWidth: 0 }}>
        <Stack spacing={{ xs: 2, sm: 3 }}>
          <Box>
            <Typography variant="body1" color="text.secondary">
              {greetingLine}
            </Typography>
            <Typography
              variant="h4"
              component="h1"
              sx={{ fontSize: { xs: '1.75rem', sm: '2.5rem' }, overflowWrap: 'anywhere' }}
            >
              What do you want to know?
            </Typography>
          </Box>

          <ErrorBanner error={error} onRetry={retry} />

          {loadingFirst ? (
            <Box data-testid="home-loading">
              <Skeleton variant="rounded" height={isPhone ? 136 : 120} sx={{ borderRadius: 3 }} />
              <Skeleton variant="text" width="60%" sx={{ mt: 1 }} />
            </Box>
          ) : (
            summary && (
              <Stack spacing={1}>
                <AiBudgetNotice budget={budget} />
                <AskComposer
                  variant="hero"
                  autoFocus
                  value={question}
                  onChange={setQuestion}
                  onSubmit={handleAsk}
                  ontologies={ontologies.map((o) => ({ id: o.id, name: o.name }))}
                  ontologyId={selectedId}
                  onOntologyChange={handleOntologyChange}
                  modes={ASK_MODES}
                  models={{
                    models,
                    selectedId: model?.id ?? null,
                    onChange: ({ id }) => {
                      setChosenModelId(id);
                      storeLastModelId(id);
                    },
                  }}
                  inputRef={composerInputRef}
                  disabled={noProvider || ontologies.length === 0 || budgetReached}
                  disabledReason={disabledReason}
                  placeholder={selected ? `Ask a question about ${selected.name}` : 'Ask a question about your data'}
                />
                {noProvider && canManageProviders && (
                  <Box>
                    <Button component={RouterLink} to={LLM_PROVIDERS_ADMIN_PATH} size="small" sx={{ minHeight: 44 }}>
                      Add a provider
                    </Button>
                  </Box>
                )}
                {failed('ontologies') && <SectionLoadError onRetry={retry} />}
                {selected && <OntologyStatusLine ontology={selected} />}
                {selected && (
                  <Box sx={{ pt: 1 }}>
                    <StarterQuestions
                      ontologyId={selected.id}
                      ontologyName={selected.name}
                      onChoose={handleChooseStarter}
                      disabled={noProvider || budgetReached}
                    />
                  </Box>
                )}
              </Stack>
            )
          )}

          {loadingFirst ? (
            <Box sx={sectionGridSx(2)}>
              <ListSkeleton rows={isPhone ? 2 : 3} />
              <ListSkeleton rows={isPhone ? 2 : 3} />
            </Box>
          ) : (
            summary && (
              <>
                {(summary.recentChats !== null || failed('recentChats') || showAttention) && (
                  <Box sx={sectionGridSx(showAttention ? 2 : 1)} data-testid="home-sections" data-columns={showAttention ? 2 : 1}>
                    {(summary.recentChats !== null || failed('recentChats')) && (
                      <RecentChats
                        chats={summary.recentChats}
                        failed={failed('recentChats')}
                        onRetry={retry}
                        max={isPhone ? 2 : 3}
                      />
                    )}
                    {showAttention && (
                      <AttentionList items={summary.attention} failed={failed('attention')} onRetry={retry} max={3} />
                    )}
                  </Box>
                )}
                <YourDataFooter
                  counts={summary.counts}
                  failed={failed('counts')}
                  onRetry={retry}
                  canAddData={canAddConnections}
                />
              </>
            )
          )}
        </Stack>
      </Box>
    </PageContainer>
  );
}
