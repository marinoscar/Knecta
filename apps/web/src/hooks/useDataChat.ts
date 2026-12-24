import { useState, useCallback, useRef } from 'react';
import { answerResearchNow, getDataChat, sendDataAgentMessage, updateDataChat } from '../services/api';
import { ONTOLOGY_DELETING, ONTOLOGY_NOT_AVAILABLE, hasErrorCode } from '../services/errorCodes';
import { api } from '../services/api';
import type { AgentMode, DataChat, DataChatMessage, DataAgentStreamEvent } from '../types';
import type { AnswerNowState } from '../components/data-agent/ResearchRunPanel';
import { useNotifications } from '../contexts/NotificationContext';

/** Streamed answer text is flushed to state at most this often (ms), not per token. */
export const CHUNK_FLUSH_MS = 50;

export interface PreferenceSuggestion {
  key: string;
  value: string;
  question: string;
  /** 'auto_captured' for an answer the user gave, 'auto_assumed' for a default they proceeded with. */
  source?: 'auto_captured' | 'auto_assumed';
}

interface UseDataChatResult {
  chat: DataChat | null;
  messages: DataChatMessage[];
  isLoading: boolean;
  isStreaming: boolean;
  streamEvents: DataAgentStreamEvent[];
  preferenceSuggestions: PreferenceSuggestion[];
  autoSavedPreferences: Array<{ key: string; value: string; source?: 'auto_captured' | 'auto_assumed' }>;
  error: string | null;
  /**
   * The chat's ontology is switched off for the Data Agent: the chat stays
   * readable but takes no new messages. From the chat's ontology flag, or from
   * the API's 409 `ONTOLOGY_NOT_AVAILABLE` on a send.
   */
  ontologyUnavailable: boolean;
  /** Why it is unavailable: the ontology is being deleted, and this chat with it (#751). */
  ontologyDeleting: boolean;
  loadChat: (id: string) => Promise<void>;
  /** `mode` defaults to Standard; `deep_research` runs Deep research (DA4.16). */
  sendMessage: (content: string, mode?: AgentMode) => Promise<void>;
  /** "Answer now" of a running Deep research answer: the report is written from what it found. */
  answerNow: () => Promise<void>;
  answerNowState: AnswerNowState;
  changeProvider: (provider: string) => Promise<void>;
  toggleWebSearch: () => Promise<void>;
  cancelStream: () => void;
  clearError: () => void;
  clearPreferenceSuggestions: () => void;
  clearAutoSavedPreferences: () => void;
}

export function useDataChat(): UseDataChatResult {
  const { notify } = useNotifications();
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const [chat, setChat] = useState<DataChat | null>(null);
  const [messages, setMessages] = useState<DataChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamEvents, setStreamEvents] = useState<DataAgentStreamEvent[]>([]);
  const [preferenceSuggestions, setPreferenceSuggestions] = useState<PreferenceSuggestion[]>([]);
  const [autoSavedPreferences, setAutoSavedPreferences] = useState<
    Array<{ key: string; value: string; source?: 'auto_captured' | 'auto_assumed' }>
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [refusedAsUnavailable, setRefusedAsUnavailable] = useState(false);
  const [refusedAsDeleting, setRefusedAsDeleting] = useState(false);
  const [answerNowState, setAnswerNowState] = useState<AnswerNowState>('idle');
  const abortControllerRef = useRef<AbortController | null>(null);
  const chatRef = useRef<DataChat | null>(null);
  // Streamed answer text: deltas are buffered and flushed in batches
  const assistantIdRef = useRef<string | null>(null);
  const pendingChunkRef = useRef('');
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Append buffered `message_chunk` text to the assistant message (one state update). */
  const flushChunks = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const pending = pendingChunkRef.current;
    const id = assistantIdRef.current;
    pendingChunkRef.current = '';
    if (!pending || !id) return;
    setMessages((prev) =>
      prev.map((m) => (m.id === id ? { ...m, content: m.content + pending } : m)),
    );
  }, []);

  /** Drop buffered text: the full text that just arrived replaces it. */
  const discardChunks = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    pendingChunkRef.current = '';
  }, []);

  // Keep chatRef in sync with chat state
  chatRef.current = chat;

  const loadChat = useCallback(async (id: string) => {
    setIsLoading(true);
    setError(null);
    setRefusedAsUnavailable(false);
    setRefusedAsDeleting(false);
    try {
      const data = await getDataChat(id);
      setChat(data);
      setMessages(data.messages || []);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to load chat';
      setError(message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const sendMessage = useCallback(
    async (content: string, mode: AgentMode = 'standard') => {
      if (!chat || isStreaming) return;

      setError(null);
      setAnswerNowState('idle');
      setStreamEvents([]);
      setPreferenceSuggestions([]);
      setAutoSavedPreferences([]);

      try {
        // Step 1: Send message to backend (creates user + assistant placeholder)
        const { userMessage, assistantMessage } = await sendDataAgentMessage(
          chat.id,
          content,
          mode,
        );

        // Step 2: Add user message to local state immediately
        const newUserMessage: DataChatMessage = {
          id: userMessage.id,
          chatId: chat.id,
          role: 'user',
          content,
          status: 'complete',
          createdAt: new Date().toISOString(),
        };

        const placeholderAssistant: DataChatMessage = {
          id: assistantMessage.id,
          chatId: chat.id,
          role: 'assistant',
          content: '',
          status: 'generating',
          // The research view shows from the first event; the stored message says the same (DA4.15)
          ...(mode === 'deep_research' ? { metadata: { mode } } : {}),
          createdAt: new Date().toISOString(),
        };

        setMessages((prev) => [...prev, newUserMessage, placeholderAssistant]);
        assistantIdRef.current = assistantMessage.id;
        discardChunks();
        setIsStreaming(true);

        // Step 3: Start SSE stream (with StrictMode delay)
        const abortController = new AbortController();
        abortControllerRef.current = abortController;

        // Small delay for React StrictMode double-fire prevention
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (abortController.signal.aborted) return;

        const token = api.getAccessToken();
        const response = await fetch(
          `/api/data-agent/chats/${chat.id}/messages/${assistantMessage.id}/stream`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
            },
            signal: abortController.signal,
          },
        );

        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw Object.assign(new Error(body?.message || `Stream failed: ${response.status}`), { code: body?.code });
        }

        // Step 4: Parse SSE stream
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });

          // Parse SSE events (separated by \n\n)
          const parts = buffer.split('\n\n');
          buffer = parts.pop() || '';

          for (const part of parts) {
            // Skip keep-alive comments
            if (part.startsWith(':')) continue;

            if (part.startsWith('data: ')) {
              try {
                const event: DataAgentStreamEvent = {
                  ...JSON.parse(part.slice(6)),
                  // Arrival time and answer, for the progress feed's step timings (#357)
                  receivedAt: Date.now(),
                  clientMessageId: assistantMessage.id,
                };

                // Answer text deltas: buffer and flush in batches. They are not
                // kept in streamEvents, so a token never re-renders the phases.
                if (event.type === 'message_chunk') {
                  pendingChunkRef.current += event.content || '';
                  if (!flushTimerRef.current) {
                    flushTimerRef.current = setTimeout(flushChunks, CHUNK_FLUSH_MS);
                  }
                  continue;
                }

                setStreamEvents((prev) => [...prev, event]);

                // Handle specific events
                switch (event.type) {
                  case 'text':
                    // The full answer replaces any streamed (or partial) text
                    discardChunks();
                    // Update assistant message content
                    setMessages((prev) =>
                      prev.map((m) =>
                        m.id === assistantMessage.id
                          ? { ...m, content: event.content || '' }
                          : m,
                      ),
                    );
                    break;

                  case 'clarification_requested':
                    setMessages((prev) =>
                      prev.map((m) =>
                        m.id === assistantMessage.id
                          ? {
                              ...m,
                              status: 'clarification_needed' as const,
                              metadata: {
                                ...m.metadata,
                                clarificationQuestions: event.questions,
                              },
                            }
                          : m,
                      ),
                    );
                    break;

                  case 'message_complete':
                    discardChunks();
                    setMessages((prev) =>
                      prev.map((m) =>
                        m.id === assistantMessage.id
                          ? {
                              ...m,
                              content: event.content || m.content,
                              status: ((event.status as any) || 'complete') as DataChatMessage['status'],
                              metadata: event.metadata as any,
                            }
                          : m,
                      ),
                    );
                    // Send browser notification (skip for clarification requests)
                    if ((event as any).status !== 'clarification_needed') {
                      notifyRef.current({
                        title: 'Analysis Complete',
                        body: ((event as any).content || 'Your query has been answered.').slice(0, 120),
                        module: 'data-agent',
                        severity: 'success',
                        clickUrl: chatRef.current ? `/agent/${chatRef.current.id}` : undefined,
                      });
                    }
                    break;

                  case 'message_error':
                    discardChunks();
                    setMessages((prev) =>
                      prev.map((m) =>
                        m.id === assistantMessage.id
                          ? {
                              ...m,
                              content: event.message || 'An error occurred',
                              status: 'failed' as const,
                            }
                          : m,
                      ),
                    );
                    setError(event.message || 'Agent error');
                    notifyRef.current({
                      title: 'Analysis Failed',
                      body: (event as any).message || 'An error occurred.',
                      module: 'data-agent',
                      severity: 'error',
                      clickUrl: chatRef.current ? `/agent/${chatRef.current.id}` : undefined,
                    });
                    break;

                  case 'preference_suggested':
                    if (event.suggestions && Array.isArray(event.suggestions)) {
                      setPreferenceSuggestions(event.suggestions as PreferenceSuggestion[]);
                    }
                    break;

                  case 'preference_auto_saved':
                    if (event.preferences && Array.isArray(event.preferences)) {
                      setAutoSavedPreferences(
                        event.preferences as Array<{
                          key: string;
                          value: string;
                          source?: 'auto_captured' | 'auto_assumed';
                        }>,
                      );
                    }
                    break;
                }
              } catch {
                // Ignore malformed SSE data
              }
            }
          }
        }
      } catch (err: any) {
        if (hasErrorCode(err, ONTOLOGY_DELETING)) {
          setRefusedAsDeleting(true);
        } else if (hasErrorCode(err, ONTOLOGY_NOT_AVAILABLE)) {
          // The chat shows a notice and a disabled composer instead of an error banner.
          setRefusedAsUnavailable(true);
          // Switched off or being deleted: the chat was opened before, so ask what its ontology is now.
          getDataChat(chat.id).then(
            (now) => setChat((prev) => (prev && now && prev.id === now.id ? { ...prev, ontology: now.ontology } : prev)),
            () => undefined,
          );
        } else if (err.name !== 'AbortError') {
          setError(err.message || 'Failed to send message');
        }
      } finally {
        // Text still buffered when the stream ends (a dropped connection) is kept
        flushChunks();
        setIsStreaming(false);
        abortControllerRef.current = null;
      }
    },
    [chat, isStreaming, flushChunks, discardChunks],
  );

  const changeProvider = useCallback(
    async (provider: string) => {
      if (!chat) return;
      try {
        const updated = await updateDataChat(chat.id, { llmProvider: provider });
        setChat((prev) => prev ? { ...prev, llmProvider: updated.llmProvider } : prev);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to update provider');
      }
    },
    [chat],
  );

  const toggleWebSearch = useCallback(async () => {
    if (!chat) return;
    const newValue = chat.webSearchEnabled === true ? false : true;
    try {
      await updateDataChat(chat.id, { webSearchEnabled: newValue });
      setChat((prev) => prev ? { ...prev, webSearchEnabled: newValue } : prev);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update web search setting');
    }
  }, [chat]);

  const cancelStream = useCallback(() => {
    abortControllerRef.current?.abort();
    // Keep what was written so far, marked as interrupted
    flushChunks();
    const id = assistantIdRef.current;
    if (id) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === id && m.status === 'generating'
            ? { ...m, status: 'failed' as const, interrupted: true }
            : m,
        ),
      );
    }
    setIsStreaming(false);
  }, [flushChunks]);

  const answerNow = useCallback(async () => {
    const id = assistantIdRef.current;
    if (!chat || !id || answerNowState !== 'idle') return;
    setAnswerNowState('pending');
    try {
      await answerResearchNow(chat.id, id);
      setAnswerNowState('stopping');
    } catch (err) {
      setAnswerNowState(hasErrorCode(err, 'RESEARCH_NOT_RUNNING') ? 'not_running' : 'error');
    }
  }, [chat, answerNowState]);

  const clearError = useCallback(() => setError(null), []);

  const clearPreferenceSuggestions = useCallback(() => setPreferenceSuggestions([]), []);

  const clearAutoSavedPreferences = useCallback(() => setAutoSavedPreferences([]), []);

  const ontologyDeleting = refusedAsDeleting || chat?.ontology?.status === 'deleting';
  const ontologyUnavailable = ontologyDeleting || refusedAsUnavailable || chat?.ontology?.dataAgentEnabled === false;

  return {
    chat,
    messages,
    isLoading,
    isStreaming,
    streamEvents,
    preferenceSuggestions,
    autoSavedPreferences,
    error,
    ontologyUnavailable,
    ontologyDeleting,
    loadChat,
    sendMessage,
    answerNow,
    answerNowState,
    changeProvider,
    toggleWebSearch,
    cancelStream,
    clearError,
    clearPreferenceSuggestions,
    clearAutoSavedPreferences,
  };
}
