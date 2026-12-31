import { useState, useCallback, useEffect, useRef } from 'react';
import { api, answerResearchNow, getDataChat, sendDataAgentMessage, stopDataAgentAnswer, updateDataChat } from '../services/api';
import { ANSWER_IN_PROGRESS, ANSWER_NOT_RUNNING, MODEL_NOT_AVAILABLE, ONTOLOGY_ACCESS_REMOVED, ONTOLOGY_DELETING, ONTOLOGY_NOT_AVAILABLE, TOKEN_BUDGET_EXCEEDED, hasErrorCode, hasErrorStatus } from '../services/errorCodes';
import { errorFromResponse, fetchWithSession, gotNoAnswer, readBody } from '../services/http';
import type { AgentMode, DataAgentActivityRecord, DataChat, DataChatMessage, DataAgentStreamEvent, ModelNotice } from '../types';
import type { AnswerNowState } from '../components/data-agent/ResearchRunPanel';
import { answerErrorText } from '../components/data-agent/answerError';
import { activityEventsFromMetadata } from '../components/data-agent/progressFeed';
import { useNotifications } from '../contexts/NotificationContext';
import { usePolling } from './usePolling';

/** Streamed answer text is flushed to state at most this often (ms), not per token. */
export const CHUNK_FLUSH_MS = 50;

/** Stop did not reach the answer. */
export const STOP_FAILED_MESSAGE = 'This answer could not be stopped. It is still being written.';

export interface PreferenceSuggestion {
  key: string;
  value: string;
  question: string;
  /** 'auto_captured' for an answer the user gave, 'auto_assumed' for a default they proceeded with. */
  source?: 'auto_captured' | 'auto_assumed';
}

/** A model by its id and display name. */
export interface ChosenModel {
  id: string;
  name: string;
}

/** A question that Knecta did not take because the person reached the daily AI budget (#998). */
export interface BudgetRefusal {
  text: string;
  /** The error's `{ limit, used, resetsAt }`. */
  details: unknown;
}

type AutoSavedPreference = { key: string; value: string; source?: 'auto_captured' | 'auto_assumed' };

interface UseDataChatResult {
  chat: DataChat | null;
  messages: DataChatMessage[];
  isLoading: boolean;
  /** An answer of this chat is being written, on the stream or while the page catches up with it. */
  isStreaming: boolean;
  /** The page lost the answer being written and asks for it again every few seconds (#817). */
  connectionLost: boolean;
  streamEvents: DataAgentStreamEvent[];
  preferenceSuggestions: PreferenceSuggestion[];
  autoSavedPreferences: AutoSavedPreference[];
  error: string | null;
  /**
   * The chat's ontology is switched off for the Data Agent: the chat stays
   * readable but takes no new messages. From the chat's ontology flag, or from
   * the API's 409 `ONTOLOGY_NOT_AVAILABLE` on a send.
   */
  ontologyUnavailable: boolean;
  /** Why it is unavailable: the ontology is being deleted, and this chat with it (#751). */
  ontologyDeleting: boolean;
  /**
   * The person no longer has access to the chat's ontology: the chat stays
   * readable and takes no question. From the chat, or from the API's 403
   * `ONTOLOGY_ACCESS_REMOVED` while the page is open.
   */
  ontologyAccessRemoved: boolean;
  /** The last question of the open chat was refused for the AI budget: it is not in the thread and there is no `error`. */
  budgetRefusal: BudgetRefusal | null;
  /** How many chats have an answer that is being written, this one or another. */
  answersInProgress: number;
  /** Opens a chat: from here on the state above is that chat's. */
  loadChat: (id: string) => Promise<void>;
  /** `mode` defaults to Standard; `deep_research` runs Deep research (DA4.16). `false`: refused for the AI budget. */
  sendMessage: (content: string, mode?: AgentMode) => Promise<void | false>;
  /** "Answer now" of a running Deep research answer: the report is written from what it found. */
  answerNow: () => Promise<void>;
  answerNowState: AnswerNowState;
  /** The model chosen in the box for the next questions of the open chat; null while the server decides (#1394). */
  chosenModel: ChosenModel | null;
  chooseModel: (model: ChosenModel | null) => void;
  /** The model in use was taken away, until the next question. */
  modelNotice: ModelNotice | null;
  toggleWebSearch: () => Promise<void>;
  /** Stops the answer on the server and keeps what was written. */
  cancelStream: () => void;
  clearError: () => void;
  clearPreferenceSuggestions: () => void;
  clearAutoSavedPreferences: () => void;
}

/** An answer that is written with no stream open here: the chat is read again until it ends. */
interface CatchUp {
  messageId: string;
  /** The stream dropped, was refused or never opened; false for a chat opened during its answer. */
  lost: boolean;
  /** The stream request got no answer, so it may never have reached Knecta. */
  unreached: boolean;
}

/** What the page holds about one chat; kept while another chat is open (#817). */
interface ChatState {
  chat: DataChat | null;
  messages: DataChatMessage[];
  isLoading: boolean;
  isStreaming: boolean;
  catchUp: CatchUp | null;
  streamEvents: DataAgentStreamEvent[];
  preferenceSuggestions: PreferenceSuggestion[];
  autoSavedPreferences: AutoSavedPreference[];
  loadError: string | null;
  error: string | null;
  refusedAsUnavailable: boolean;
  refusedAsDeleting: boolean;
  refusedAsNoAccess: boolean;
  budgetRefusal: BudgetRefusal | null;
  answerNowState: AnswerNowState;
  chosenModel: ChosenModel | null;
  modelNotice: ModelNotice | null;
  /** The notice that was up when the last question was sent: its answer reports it once more. */
  seenNotice: ModelNotice | null;
}

const EMPTY: ChatState = {
  chat: null,
  messages: [],
  isLoading: false,
  isStreaming: false,
  catchUp: null,
  streamEvents: [],
  preferenceSuggestions: [],
  autoSavedPreferences: [],
  loadError: null,
  error: null,
  refusedAsUnavailable: false,
  refusedAsDeleting: false,
  refusedAsNoAccess: false,
  budgetRefusal: null,
  answerNowState: 'idle',
  chosenModel: null,
  modelNotice: null,
  seenNotice: null,
};

/** One stream request and the text it has not shown yet. */
interface StreamRun {
  messageId: string;
  controller: AbortController;
  /** The server answered the request, so the answer is written with or without this page. */
  answered: boolean;
  /** Stop was pressed: nothing that still arrives counts. */
  stopped: boolean;
  /** `message_complete` or `message_error` arrived. */
  ended: boolean;
  /** Deltas are buffered and flushed in batches. */
  pending: string;
  timer: ReturnType<typeof setTimeout> | null;
}

type Patch = Partial<ChatState> | ((state: ChatState) => Partial<ChatState>);

/** The refusal for the AI budget; null for any other error. */
const budgetRefusalOf = (err: unknown, text: string): BudgetRefusal | null =>
  hasErrorCode(err, TOKEN_BUDGET_EXCEEDED) ? { text, details: (err as { details?: unknown }).details } : null;

const errorText = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);

/** What an answer that ended says about models: the notice, unless the person has seen it, and the model of the next question. */
function modelsAfterAnswer(state: ChatState, metadata: DataChatMessage['metadata']): Partial<ChatState> {
  const { answerModel, modelNotice } = metadata ?? {};
  const seen = modelNotice && state.seenNotice?.from === modelNotice.from && state.seenNotice.to === modelNotice.to;
  return {
    ...(modelNotice && !seen ? { modelNotice } : {}),
    ...(state.chat && answerModel?.id ? { chat: { ...state.chat, model: { id: answerModel.id, name: answerModel.name } } } : {}),
    // The chosen model was lost before it could answer
    ...(modelNotice && state.chosenModel?.name === modelNotice.from ? { chosenModel: null } : {}),
  };
}

/** The stored message as the API creates it: no stream request has claimed it. */
const isUnclaimed = (message: DataChatMessage): boolean =>
  message.metadata !== undefined && message.metadata !== null && Object.keys(message.metadata).every((key) => key === 'mode');

/** The events of a dropped stream, followed by the stored activity that is newer than them. */
function withStoredActivity(events: DataAgentStreamEvent[], stored: DataAgentActivityRecord[] | undefined): DataAgentStreamEvent[] {
  if (events.length === 0 || !stored?.length) return events;
  let last = -1;
  let startedAt = events[0].receivedAt ?? Date.now();
  for (const e of events) {
    if (e.type !== 'activity' || typeof e.atMs !== 'number') continue;
    last = Math.max(last, e.atMs);
    if (e.receivedAt !== undefined) startedAt = Math.min(startedAt, e.receivedAt - e.atMs);
  }
  const { clientMessageId } = events[0];
  const newer = activityEventsFromMetadata(stored)
    .filter((e) => (e.atMs ?? 0) > last)
    .map((e) => ({ ...e, receivedAt: startedAt + (e.atMs ?? 0), clientMessageId }));
  return newer.length ? [...events, ...newer] : events;
}

/**
 * The open chat of the Data Agent. State is kept per chat, so an answer goes
 * on in one chat while another one is read or asked. An answer whose stream
 * is lost, or that was already being written when the chat was opened, is
 * followed by reading the chat again until it ends (#817).
 */
export function useDataChat(): UseDataChatResult {
  const { notify } = useNotifications();
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const [chats, setChats] = useState<Record<string, ChatState>>({});
  // The same value, ahead of the render, for code that runs between two of them
  const chatsRef = useRef(chats);
  const [openId, setOpenId] = useState<string | null>(null);
  const openIdRef = useRef<string | null>(null);

  const runs = useRef(new Map<string, StreamRun>());
  /** Chats whose question is on its way to the API. */
  const sending = useRef(new Set<string>());
  const mounted = useRef(true);

  const stateOf = useCallback((chatId: string): ChatState => chatsRef.current[chatId] ?? EMPTY, []);

  const patch = useCallback((chatId: string, change: Patch) => {
    const before = chatsRef.current[chatId] ?? EMPTY;
    const next = { ...before, ...(typeof change === 'function' ? change(before) : change) };
    chatsRef.current = { ...chatsRef.current, [chatId]: next };
    if (mounted.current) setChats(chatsRef.current);
  }, []);

  /** Changes the open chat's state. */
  const patchOpen = useCallback(
    (change: Patch) => {
      if (openIdRef.current) patch(openIdRef.current, change);
    },
    [patch],
  );

  const patchMessage = useCallback(
    (chatId: string, messageId: string, change: (message: DataChatMessage) => DataChatMessage) =>
      patch(chatId, (s) => ({ messages: s.messages.map((m) => (m.id === messageId ? change(m) : m)) })),
    [patch],
  );

  // A stream belongs to the page: leaving it closes them all. The server goes on writing.
  useEffect(() => {
    mounted.current = true;
    const open = runs.current;
    return () => {
      mounted.current = false;
      for (const run of open.values()) {
        if (run.timer) clearTimeout(run.timer);
        // One that has no answer yet is closed when it gets one: the server must hear of the question
        if (run.answered) run.controller.abort();
      }
    };
  }, []);

  /** Drop buffered text: the full text that just arrived replaces it. */
  const discardChunks = useCallback((run: StreamRun) => {
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
    run.pending = '';
  }, []);

  /** Append buffered `message_chunk` text to the assistant message (one state update). */
  const flushChunks = useCallback(
    (chatId: string, run: StreamRun) => {
      const { pending } = run;
      discardChunks(run);
      if (pending) patchMessage(chatId, run.messageId, (m) => ({ ...m, content: m.content + pending }));
    },
    [discardChunks, patchMessage],
  );

  /** Tells the person that an answer ended; nothing for a question back or a stopped answer. */
  const announceEnd = useCallback((chatId: string, status: DataChatMessage['status'], text: string | null | undefined) => {
    if (status !== 'complete' && status !== 'failed') return;
    const failed = status === 'failed';
    void notifyRef.current({
      title: failed ? 'Analysis Failed' : 'Analysis Complete',
      body: failed ? text || 'An error occurred.' : (text || 'Your query has been answered.').slice(0, 120),
      module: 'data-agent',
      severity: failed ? 'error' : 'success',
      clickUrl: `/agent/${chatId}`,
    });
  }, []);

  const handleEvent = useCallback(
    (chatId: string, run: StreamRun, event: DataAgentStreamEvent) => {
      const { messageId } = run;
      // Answer text deltas: buffer and flush in batches. They are not kept in
      // streamEvents, so a token never re-renders the phases.
      if (event.type === 'message_chunk') {
        run.pending += event.content || '';
        if (!run.timer) run.timer = setTimeout(() => flushChunks(chatId, run), CHUNK_FLUSH_MS);
        return;
      }

      patch(chatId, (s) => ({ streamEvents: [...s.streamEvents, event] }));

      switch (event.type) {
        case 'text':
          // The full answer replaces any streamed (or partial) text
          discardChunks(run);
          patchMessage(chatId, messageId, (m) => ({ ...m, content: event.content || '' }));
          break;

        case 'clarification_requested':
          patchMessage(chatId, messageId, (m) => ({
            ...m,
            status: 'clarification_needed',
            metadata: { ...m.metadata, clarificationQuestions: event.questions },
          }));
          break;

        case 'message_complete': {
          run.ended = true;
          discardChunks(run);
          const status = (event.status || 'complete') as DataChatMessage['status'];
          patchMessage(chatId, messageId, (m) => ({
            ...m,
            content: event.content || m.content,
            status,
            metadata: event.metadata as DataChatMessage['metadata'],
          }));
          patch(chatId, (s) => modelsAfterAnswer(s, event.metadata as DataChatMessage['metadata']));
          announceEnd(chatId, status, event.content);
          break;
        }

        case 'message_error': {
          run.ended = true;
          discardChunks(run);
          const text = event.message || 'An error occurred';
          patchMessage(chatId, messageId, (m) => ({ ...m, content: text, status: 'failed' }));
          patch(chatId, { error: event.message || 'Agent error' });
          announceEnd(chatId, 'failed', event.message);
          break;
        }

        case 'preference_suggested':
          if (Array.isArray(event.suggestions)) patch(chatId, { preferenceSuggestions: event.suggestions });
          break;

        case 'preference_auto_saved':
          if (Array.isArray(event.preferences)) patch(chatId, { autoSavedPreferences: event.preferences });
          break;
      }
    },
    [patch, patchMessage, flushChunks, discardChunks, announceEnd],
  );

  /** A send or a stream that the ontology's state refused; false for any other error. */
  const refusedByOntology = useCallback(
    (chatId: string, err: unknown): boolean => {
      if (hasErrorCode(err, ONTOLOGY_ACCESS_REMOVED)) {
        patch(chatId, { refusedAsNoAccess: true });
        return true;
      }
      if (hasErrorCode(err, ONTOLOGY_DELETING)) {
        patch(chatId, { refusedAsDeleting: true });
        return true;
      }
      if (!hasErrorCode(err, ONTOLOGY_NOT_AVAILABLE)) return false;
      // The chat shows a notice and a disabled composer instead of an error banner.
      patch(chatId, { refusedAsUnavailable: true });
      // Switched off or being deleted: the chat was opened before, so ask what its ontology is now.
      getDataChat(chatId).then(
        (now) => {
          if (now) patch(chatId, (s) => (s.chat ? { chat: { ...s.chat, ontology: now.ontology } } : {}));
        },
        () => undefined,
      );
      return true;
    },
    [patch],
  );

  /** Runs the agent for a pending message and follows it to its end, or to the loss of the stream. */
  const followStream = useCallback(
    async (chatId: string, messageId: string): Promise<void | false> => {
      const run: StreamRun = { messageId, controller: new AbortController(), answered: false, stopped: false, ended: false, pending: '', timer: null };
      runs.current.set(chatId, run);
      const { signal } = run.controller;
      let lost: { unreached: boolean } | null = null;
      let refusal: BudgetRefusal | null = null;
      try {
        const response = await fetchWithSession(api, `/data-agent/chats/${chatId}/messages/${messageId}/stream`, { method: 'POST', signal });
        run.answered = true;
        if (!mounted.current) {
          run.controller.abort();
          return;
        }
        if (!response.ok) throw await errorFromResponse(response);
        patch(chatId, { catchUp: null });

        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await readBody(() => reader.read());
          if (done || run.stopped) break;
          buffer += decoder.decode(value, { stream: true });
          // SSE events are separated by an empty line
          const parts = buffer.split('\n\n');
          buffer = parts.pop() || '';
          for (const part of parts) {
            // Anything else is a keep-alive comment
            if (!part.startsWith('data: ')) continue;
            let event: DataAgentStreamEvent;
            try {
              event = JSON.parse(part.slice(6));
            } catch {
              continue;
            }
            // Arrival time and answer, for the progress feed's step timings (#357)
            handleEvent(chatId, run, { ...event, receivedAt: Date.now(), clientMessageId: messageId });
          }
        }
        if (!run.ended) lost = { unreached: false };
      } catch (err) {
        if (hasErrorCode(err, ANSWER_IN_PROGRESS)) lost = { unreached: false };
        // Also a connection that broke off after the answer ended: nothing is missing then
        else if (gotNoAnswer(err)) lost = run.ended ? null : { unreached: !run.answered };
        else if (!run.stopped) {
          const { messages } = stateOf(chatId);
          const asked = messages[messages.findIndex((m) => m.id === messageId) - 1];
          refusal = budgetRefusalOf(err, asked?.role === 'user' ? asked.content : '');
          if (refusal) {
            // The page says so above the box, and the question goes back into it
            const gone = [messageId, asked?.role === 'user' ? asked.id : null];
            patch(chatId, (s) => ({ catchUp: null, budgetRefusal: refusal, messages: s.messages.filter((m) => !gone.includes(m.id)) }));
          } else {
            const text = errorText(err, 'The answer could not be started');
            const refused = refusedByOntology(chatId, err);
            patchMessage(chatId, messageId, (m) => (m.status === 'generating' ? { ...m, content: m.content || text, status: 'failed' } : m));
            patch(chatId, { catchUp: null, ...(refused ? {} : { error: text }) });
          }
        }
      } finally {
        // After Stop the state is `cancelStream`'s, and maybe already that of a new question
        if (runs.current.get(chatId) === run) {
          runs.current.delete(chatId);
          // Text still buffered when the stream breaks off is kept
          flushChunks(chatId, run);
          if (!lost) patch(chatId, { isStreaming: false });
          else if (mounted.current) patch(chatId, { catchUp: { messageId, lost: true, unreached: lost.unreached } });
        }
      }
      return refusal ? false : undefined;
    },
    [stateOf, patch, patchMessage, flushChunks, handleEvent, refusedByOntology],
  );

  /** Takes the chat as the API has it while the page catches up with an answer; ends when the answer has. */
  const applyStored = useCallback(
    (chatId: string, catchUp: CatchUp, stored: DataChat) => {
      const messages = stored.messages ?? [];
      const answer = messages.find((m) => m.id === catchUp.messageId);
      if (answer?.status === 'generating') {
        // The stream request never arrived: send it again, or nobody writes this answer
        if (catchUp.unreached && isUnclaimed(answer)) {
          void followStream(chatId, answer.id);
          return;
        }
        patch(chatId, (s) => ({
          chat: stored,
          messages: messages.map((m) =>
            m.id === answer.id ? { ...m, content: m.content || (s.messages.find((shown) => shown.id === m.id)?.content ?? '') } : m,
          ),
          streamEvents: withStoredActivity(s.streamEvents, answer.metadata?.activity),
        }));
        return;
      }
      const failure = answer?.status === 'failed' ? answerErrorText(answer.metadata?.error) ?? answer.content : null;
      patch(chatId, (s) => ({
        chat: stored,
        messages,
        isStreaming: false,
        catchUp: null,
        // The stored activity covers what the dropped stream did not bring
        streamEvents: answer?.metadata?.activity?.length ? [] : s.streamEvents,
        ...(failure ? { error: failure } : {}),
      }));
      patch(chatId, (s) => modelsAfterAnswer(s, answer?.metadata));
      if (answer) announceEnd(chatId, answer.status, failure ?? answer.content);
    },
    [patch, followStream, announceEnd],
  );

  /** Reads a chat whose answer the page catches up with; rejects when Knecta did not answer. */
  const readAnswer = useCallback(
    async (chatId: string) => {
      const { catchUp } = stateOf(chatId);
      if (!catchUp || runs.current.has(chatId)) return;
      let stored: DataChat;
      try {
        stored = await getDataChat(chatId);
      } catch (err) {
        // The chat was deleted: nothing is left to wait for
        if (!hasErrorStatus(err, 404)) throw err;
        if (stateOf(chatId).catchUp !== catchUp) return;
        const text = errorText(err, 'This chat no longer exists');
        patchMessage(chatId, catchUp.messageId, (m) => ({ ...m, content: text, status: 'failed' }));
        patch(chatId, { isStreaming: false, catchUp: null, error: text });
        return;
      }
      // Stopped, asked again or found meanwhile
      if (!mounted.current || stateOf(chatId).catchUp !== catchUp || runs.current.has(chatId)) return;
      applyStored(chatId, catchUp, stored);
    },
    [stateOf, patch, patchMessage, applyStored],
  );

  const behind = Object.keys(chats).filter((id) => chats[id].catchUp);
  const { failing } = usePolling(() => Promise.all(behind.map(readAnswer)), { active: behind.length > 0 });

  const loadChat = useCallback(
    async (id: string) => {
      openIdRef.current = id;
      setOpenId(id);
      const before = stateOf(id).messages;
      patch(id, { isLoading: true, loadError: null, refusedAsUnavailable: false, refusedAsDeleting: false, refusedAsNoAccess: false });
      try {
        const data = await getDataChat(id);
        const now = stateOf(id);
        if (now.catchUp && !runs.current.has(id)) {
          applyStored(id, now.catchUp, data);
        } else if (runs.current.has(id) || sending.current.has(id) || now.messages !== before) {
          // Asked, written or stopped here since: this page knows more than the answer to this request
          patch(id, { chat: data });
        } else {
          const messages = data.messages || [];
          const last = messages[messages.length - 1];
          const writing = last?.role === 'assistant' && last.status === 'generating';
          patch(id, {
            chat: data,
            messages,
            isStreaming: writing,
            catchUp: writing ? { messageId: last.id, lost: false, unreached: false } : null,
            modelNotice: now.chosenModel ? null : (data.modelNotice ?? null),
          });
        }
      } catch (err) {
        patch(id, { loadError: errorText(err, 'Failed to load chat') });
      } finally {
        patch(id, { isLoading: false });
      }
    },
    [stateOf, patch, applyStored],
  );

  /** Says which model answers in place of a chosen one that was refused. */
  const noticeLostModel = useCallback(
    async (chatId: string, from: string) => {
      const stored = await getDataChat(chatId).catch(() => null);
      if (!stored?.model) return;
      const { model } = stored;
      const notice: ModelNotice = { code: 'model_unavailable', from, to: model.name };
      patch(chatId, (s) => ({ modelNotice: notice, seenNotice: notice, ...(s.chat ? { chat: { ...s.chat, model } } : {}) }));
    },
    [patch],
  );

  const sendMessage = useCallback(
    async (content: string, mode: AgentMode = 'standard'): Promise<void | false> => {
      const chatId = openIdRef.current;
      if (!chatId || sending.current.has(chatId)) return;
      const { chat, messages, isStreaming, chosenModel, modelNotice } = stateOf(chatId);
      if (!chat || isStreaming) return;

      sending.current.add(chatId);
      patch(chatId, {
        loadError: null,
        error: null,
        budgetRefusal: null,
        answerNowState: 'idle',
        modelNotice: null,
        // The first question of a chat can come from home: the notice was up for no time at all
        seenNotice: messages.length > 0 ? modelNotice : null,
        streamEvents: [],
        preferenceSuggestions: [],
        autoSavedPreferences: [],
      });

      let messageId: string;
      try {
        // Creates the question and the pending answer
        const { userMessage, assistantMessage } = await sendDataAgentMessage(chatId, content, mode, chosenModel?.id).catch((err: unknown) => {
          if (!chosenModel || !hasErrorCode(err, MODEL_NOT_AVAILABLE)) throw err;
          // The chosen model was taken away, and nothing was made: the server chooses
          patch(chatId, { chosenModel: null });
          return sendDataAgentMessage(chatId, content, mode).then((sent) => {
            void noticeLostModel(chatId, chosenModel.name);
            return sent;
          });
        });
        messageId = assistantMessage.id;
        const createdAt = new Date().toISOString();
        patch(chatId, (s) => ({
          isStreaming: true,
          messages: [
            ...s.messages,
            { id: userMessage.id, chatId, role: 'user', content, status: 'complete', createdAt },
            {
              id: messageId,
              chatId,
              role: 'assistant',
              content: '',
              status: 'generating',
              // The research view shows from the first event; the stored message says the same (DA4.15)
              ...(mode === 'deep_research' ? { metadata: { mode } } : {}),
              createdAt,
            },
          ],
        }));
      } catch (err) {
        patch(chatId, { modelNotice });
        const budgetRefusal = budgetRefusalOf(err, content);
        if (budgetRefusal) {
          patch(chatId, { budgetRefusal });
          return false;
        }
        if (!refusedByOntology(chatId, err)) patch(chatId, { error: errorText(err, 'Failed to send message') });
        return;
      } finally {
        sending.current.delete(chatId);
      }
      return followStream(chatId, messageId);
    },
    [stateOf, patch, refusedByOntology, followStream, noticeLostModel],
  );

  const chooseModel = useCallback((chosenModel: ChosenModel | null) => patchOpen({ chosenModel, modelNotice: null }), [patchOpen]);

  const toggleWebSearch = useCallback(async () => {
    const chatId = openIdRef.current;
    const chat = chatId ? stateOf(chatId).chat : null;
    if (!chatId || !chat) return;
    // Unset (null) means on, as the API reads it: only false is off
    const webSearchEnabled = chat.webSearchEnabled === false;
    try {
      await updateDataChat(chatId, { webSearchEnabled });
      patch(chatId, (s) => (s.chat ? { chat: { ...s.chat, webSearchEnabled } } : {}));
    } catch (err) {
      patch(chatId, { error: errorText(err, 'Failed to update web search setting') });
    }
  }, [stateOf, patch]);

  /** Stop did not work: what is stored now, and the page goes on following an answer that is still written. */
  const resumeAfterStop = useCallback(
    async (chatId: string, messageId: string, err: unknown) => {
      const notRunning = hasErrorCode(err, ANSWER_NOT_RUNNING);
      const stored = notRunning ? await getDataChat(chatId).catch(() => null) : null;
      const now = stateOf(chatId);
      // Another question was asked since: this answer is found with the next load
      if (!mounted.current || now.isStreaming || now.messages[now.messages.length - 1]?.id !== messageId) return;
      const answer = stored?.messages?.find((m) => m.id === messageId);
      // Stopped before the server had started it: nobody writes it
      if (answer?.status === 'generating' && isUnclaimed(answer)) return;
      const catchUp: CatchUp = { messageId, lost: !notRunning, unreached: false };
      patchMessage(chatId, messageId, (m) => ({ ...m, status: 'generating', interrupted: undefined }));
      patch(chatId, { isStreaming: true, catchUp });
      if (stored) applyStored(chatId, catchUp, stored);
      if (stateOf(chatId).catchUp) patch(chatId, { error: STOP_FAILED_MESSAGE });
    },
    [stateOf, patch, patchMessage, applyStored],
  );

  const cancelStream = useCallback(() => {
    const chatId = openIdRef.current;
    if (!chatId) return;
    const run = runs.current.get(chatId);
    const messageId = run?.messageId ?? stateOf(chatId).catchUp?.messageId;
    if (!messageId) return;
    if (run) {
      run.stopped = true;
      runs.current.delete(chatId);
      flushChunks(chatId, run);
    }
    // Keep what was written so far
    patchMessage(chatId, messageId, (m) => (m.status === 'generating' ? { ...m, status: 'cancelled', interrupted: true } : m));
    patch(chatId, { isStreaming: false, catchUp: null });
    // Closing the request alone does not stop the server
    void stopDataAgentAnswer(chatId, messageId)
      .catch((err: unknown) => (run?.ended ? undefined : resumeAfterStop(chatId, messageId, err)))
      .finally(() => run?.controller.abort());
  }, [stateOf, patch, patchMessage, flushChunks, resumeAfterStop]);

  const answerNow = useCallback(async () => {
    const chatId = openIdRef.current;
    if (!chatId) return;
    const { answerNowState, catchUp } = stateOf(chatId);
    const messageId = runs.current.get(chatId)?.messageId ?? catchUp?.messageId;
    if (!messageId || answerNowState !== 'idle') return;
    patch(chatId, { answerNowState: 'pending' });
    try {
      await answerResearchNow(chatId, messageId);
      patch(chatId, { answerNowState: 'stopping' });
    } catch (err) {
      patch(chatId, { answerNowState: hasErrorCode(err, 'RESEARCH_NOT_RUNNING') ? 'not_running' : 'error' });
    }
  }, [stateOf, patch]);

  const clearError = useCallback(() => patchOpen({ error: null, loadError: null }), [patchOpen]);

  const clearPreferenceSuggestions = useCallback(() => patchOpen({ preferenceSuggestions: [] }), [patchOpen]);

  const clearAutoSavedPreferences = useCallback(() => patchOpen({ autoSavedPreferences: [] }), [patchOpen]);

  const open = (openId && chats[openId]) || EMPTY;
  const ontologyDeleting = open.refusedAsDeleting || open.chat?.ontology?.status === 'deleting';
  const ontologyAccessRemoved = open.refusedAsNoAccess || open.chat?.ontologyAccess === 'none';
  const ontologyUnavailable = ontologyDeleting || open.refusedAsUnavailable || open.chat?.ontology?.dataAgentEnabled === false;

  return {
    chat: open.chat,
    messages: open.messages,
    isLoading: open.isLoading,
    isStreaming: open.isStreaming,
    connectionLost: open.catchUp !== null && (open.catchUp.lost || failing),
    streamEvents: open.streamEvents,
    preferenceSuggestions: open.preferenceSuggestions,
    autoSavedPreferences: open.autoSavedPreferences,
    error: open.loadError ?? open.error,
    ontologyUnavailable,
    ontologyDeleting,
    ontologyAccessRemoved,
    budgetRefusal: open.budgetRefusal,
    answersInProgress: Object.values(chats).filter((c) => c.isStreaming).length,
    loadChat,
    sendMessage,
    answerNow,
    answerNowState: open.answerNowState,
    chosenModel: open.chosenModel,
    chooseModel,
    modelNotice: open.modelNotice,
    toggleWebSearch,
    cancelStream,
    clearError,
    clearPreferenceSuggestions,
    clearAutoSavedPreferences,
  };
}
