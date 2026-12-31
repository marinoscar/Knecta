import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useDataChat, CHUNK_FLUSH_MS } from '../../hooks/useDataChat';
import * as api from '../../services/api';
import type { DataChat } from '../../types';

vi.mock('../../services/api', () => ({
  getDataChat: vi.fn(),
  sendDataAgentMessage: vi.fn(),
  updateDataChat: vi.fn(),
  answerResearchNow: vi.fn(),
  stopDataAgentAnswer: vi.fn(),
  api: { getAccessToken: vi.fn(() => 'token') },
}));

vi.mock('../../contexts/NotificationContext', () => ({
  useNotifications: () => ({ notify: vi.fn() }),
}));

const chat: DataChat = {
  id: 'chat-1',
  name: 'Revenue',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  messages: [],
};

const sse = (event: object) => `data: ${JSON.stringify(event)}\n\n`;

/**
 * A fetch response whose body the test feeds by hand, so it can check the
 * state between SSE frames.
 */
function controllableStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const encoder = new TextEncoder();
  return {
    response: { ok: true, status: 200, body } as unknown as Response,
    push: (...events: object[]) => controller.enqueue(encoder.encode(events.map(sse).join(''))),
    close: () => controller.close(),
  };
}

async function setup(mode?: 'standard' | 'deep_research') {
  vi.mocked(api.getDataChat).mockResolvedValue(chat);
  vi.mocked(api.sendDataAgentMessage).mockResolvedValue({
    userMessage: { id: 'u-1' },
    assistantMessage: { id: 'a-1' },
  } as any);
  const stream = controllableStream();
  const fetchMock = vi.fn().mockResolvedValue(stream.response);
  vi.stubGlobal('fetch', fetchMock);

  const hook = renderHook(() => useDataChat());
  await act(async () => {
    await hook.result.current.loadChat('chat-1');
  });
  let sending!: Promise<void>;
  act(() => {
    sending = hook.result.current.sendMessage('What is revenue by region?', mode);
  });
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const assistant = () => hook.result.current.messages.find((m) => m.id === 'a-1')!;
  return { hook, stream, sending, assistant };
}

describe('useDataChat — streaming answer text', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('appends message_chunk deltas in batches, then the final text replaces them', async () => {
    const { hook, stream, sending, assistant } = await setup();

    await act(async () => {
      stream.push(
        { type: 'phase_start', phase: 'explainer', description: 'Synthesizing answer' },
        { type: 'message_chunk', content: 'West ' },
        { type: 'message_chunk', content: 'leads' },
      );
    });
    // Batched: the two deltas land together after the flush interval
    await waitFor(() => expect(assistant().content).toBe('West leads'), { timeout: CHUNK_FLUSH_MS * 20 });
    expect(assistant().status).toBe('generating');
    // Chunks are not kept as stream events (no re-render of the phases per token)
    expect(hook.result.current.streamEvents.map((e) => e.type)).toEqual(['phase_start']);

    await act(async () => {
      stream.push(
        { type: 'message_chunk', content: ' with 20' },
        { type: 'text', content: 'West leads with 20.' },
        { type: 'message_complete', content: 'West leads with 20.', status: 'complete', metadata: {} },
      );
      stream.close();
      await sending;
    });

    expect(assistant().content).toBe('West leads with 20.');
    expect(assistant().status).toBe('complete');
    // The buffered delta never lands after the full text
    await new Promise((r) => setTimeout(r, CHUNK_FLUSH_MS * 2));
    expect(assistant().content).toBe('West leads with 20.');
    expect(hook.result.current.isStreaming).toBe(false);
  });

  it('keeps step_result events for the early table', async () => {
    const { hook, stream, sending } = await setup();

    await act(async () => {
      stream.push({ type: 'step_result', stepId: 1, columns: ['region'], rows: [['West']], rowCount: 1, truncated: false });
    });
    await waitFor(() =>
      expect(hook.result.current.streamEvents.some((e) => e.type === 'step_result')).toBe(true),
    );

    await act(async () => {
      stream.push({ type: 'message_complete', content: 'Done', status: 'complete', metadata: {} });
      stream.close();
      await sending;
    });
  });

  it('Stop keeps the partial text, marks the message as stopped and stops the answer on the server', async () => {
    vi.mocked(api.stopDataAgentAnswer).mockResolvedValue({ status: 'stopping' });
    const { hook, stream, assistant } = await setup();

    await act(async () => {
      stream.push({ type: 'message_chunk', content: 'Revenue grew ' });
    });
    // Stop before the batch is flushed: the buffered text is still kept
    act(() => {
      hook.result.current.cancelStream();
    });

    expect(assistant().content).toBe('Revenue grew ');
    expect(assistant().status).toBe('cancelled');
    expect(assistant().interrupted).toBe(true);
    expect(api.stopDataAgentAnswer).toHaveBeenCalledWith('chat-1', 'a-1');
    expect(hook.result.current.isStreaming).toBe(false);
  });
});

describe('useDataChat — preference events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the source of each suggested preference', async () => {
    const { hook, stream, sending } = await setup();

    await act(async () => {
      stream.push({
        type: 'preference_suggested',
        suggestions: [
          { key: 'Which year?', value: '2025', source: 'auto_captured', question: 'Which year?' },
          { key: 'Which region?', value: 'All regions', source: 'auto_assumed', question: 'Which region?' },
        ],
      });
    });
    await waitFor(() => expect(hook.result.current.preferenceSuggestions).toHaveLength(2));
    expect(hook.result.current.preferenceSuggestions.map((s) => s.source)).toEqual([
      'auto_captured',
      'auto_assumed',
    ]);

    await act(async () => {
      stream.push({ type: 'message_complete', content: 'Done', status: 'complete', metadata: {} });
      stream.close();
      await sending;
    });
  });

  it('keeps the source of each auto-saved preference', async () => {
    const { hook, stream, sending } = await setup();

    await act(async () => {
      stream.push({
        type: 'preference_auto_saved',
        preferences: [{ key: 'Which region?', value: 'All regions', source: 'auto_assumed' }],
      });
    });
    await waitFor(() =>
      expect(hook.result.current.autoSavedPreferences).toEqual([
        { key: 'Which region?', value: 'All regions', source: 'auto_assumed' },
      ]),
    );

    await act(async () => {
      stream.push({ type: 'message_complete', content: 'Done', status: 'complete', metadata: {} });
      stream.close();
      await sending;
    });
  });
});

describe('useDataChat — ontology switched off for the Data Agent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const onOntology = (dataAgentEnabled: boolean): DataChat => ({
    ...chat,
    ontology: { id: 'ont-1', name: 'Legacy CRM', status: 'ready', datasetCount: 2, semanticModelId: 'sm-1', dataAgentEnabled },
  });

  it('is unavailable when the chat says its ontology is off', async () => {
    vi.mocked(api.getDataChat).mockResolvedValue(onOntology(false));
    const hook = renderHook(() => useDataChat());
    await act(async () => {
      await hook.result.current.loadChat('chat-1');
    });
    expect(hook.result.current.ontologyUnavailable).toBe(true);
  });

  it('is available for an ontology that is on, or a chat without the flag', async () => {
    vi.mocked(api.getDataChat).mockResolvedValue(onOntology(true));
    const hook = renderHook(() => useDataChat());
    await act(async () => {
      await hook.result.current.loadChat('chat-1');
    });
    expect(hook.result.current.ontologyUnavailable).toBe(false);

    vi.mocked(api.getDataChat).mockResolvedValue(chat);
    await act(async () => {
      await hook.result.current.loadChat('chat-1');
    });
    expect(hook.result.current.ontologyUnavailable).toBe(false);
  });

  it('turns unavailable on a 409 ONTOLOGY_NOT_AVAILABLE, without an error banner, and resets on the next load', async () => {
    vi.mocked(api.getDataChat).mockResolvedValue(chat);
    vi.mocked(api.sendDataAgentMessage).mockRejectedValue(
      Object.assign(new Error('Ontology is not available in the Data Agent'), { status: 409, code: 'ONTOLOGY_NOT_AVAILABLE' }),
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const hook = renderHook(() => useDataChat());
    await act(async () => {
      await hook.result.current.loadChat('chat-1');
    });

    await act(async () => {
      await hook.result.current.sendMessage('Revenue by region?');
    });
    expect(hook.result.current.ontologyUnavailable).toBe(true);
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.messages).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      await hook.result.current.loadChat('chat-1');
    });
    expect(hook.result.current.ontologyUnavailable).toBe(false);
  });

  it('says that the ontology is being deleted, from the chat or from a refused message (#751)', async () => {
    const deleting: DataChat = { ...chat, ontology: { id: 'ont-1', name: 'Legacy CRM', status: 'deleting', datasetCount: 2, semanticModelId: 'sm-1', dataAgentEnabled: false } };
    vi.mocked(api.getDataChat).mockResolvedValue(deleting);
    const hook = renderHook(() => useDataChat());
    const load = () => act(async () => { await hook.result.current.loadChat('chat-1'); });
    const send = () => act(async () => { await hook.result.current.sendMessage('Revenue by region?'); });
    await load();
    expect(hook.result.current).toMatchObject({ ontologyDeleting: true, ontologyUnavailable: true });

    // Opened before the deletion began; the API names it.
    vi.mocked(api.getDataChat).mockResolvedValue(onOntology(true));
    await load();
    expect(hook.result.current).toMatchObject({ ontologyDeleting: false, ontologyUnavailable: false });
    vi.mocked(api.sendDataAgentMessage).mockRejectedValue(Object.assign(new Error('x'), { status: 409, code: 'ONTOLOGY_DELETING' }));
    await send();
    expect(hook.result.current).toMatchObject({ ontologyDeleting: true, ontologyUnavailable: true, error: null });

    // Refused as "not available": the chat is read again to learn why.
    await load();
    vi.mocked(api.sendDataAgentMessage).mockRejectedValue(Object.assign(new Error('x'), { status: 409, code: 'ONTOLOGY_NOT_AVAILABLE' }));
    vi.mocked(api.getDataChat).mockResolvedValue(deleting);
    await send();
    expect(hook.result.current).toMatchObject({ ontologyDeleting: true, error: null });
  });

  it('takes no question once access to the ontology is gone, and says so without an error (#1385)', async () => {
    vi.mocked(api.getDataChat).mockResolvedValue({ ...chat, ontologyAccess: 'ok' });
    vi.mocked(api.sendDataAgentMessage).mockRejectedValue(Object.assign(new Error('x'), { status: 403, code: 'ONTOLOGY_ACCESS_REMOVED' }));
    const hook = renderHook(() => useDataChat());
    const load = () => act(async () => { await hook.result.current.loadChat('chat-1'); });
    await load();
    expect(hook.result.current.ontologyAccessRemoved).toBe(false);
    await act(async () => { await hook.result.current.sendMessage('Revenue by region?'); });
    expect(hook.result.current).toMatchObject({ ontologyAccessRemoved: true, ontologyUnavailable: false, error: null, messages: [] });

    // Shared again: a new load asks again. Or the chat itself says it.
    await load();
    expect(hook.result.current.ontologyAccessRemoved).toBe(false);
    vi.mocked(api.getDataChat).mockResolvedValue({ ...chat, ontologyAccess: 'none' });
    await load();
    expect(hook.result.current.ontologyAccessRemoved).toBe(true);
  });

  it('keeps other send errors as errors', async () => {
    vi.mocked(api.getDataChat).mockResolvedValue(chat);
    vi.mocked(api.sendDataAgentMessage).mockRejectedValue(Object.assign(new Error('Boom'), { status: 500 }));
    const hook = renderHook(() => useDataChat());
    await act(async () => {
      await hook.result.current.loadChat('chat-1');
    });
    await act(async () => {
      await hook.result.current.sendMessage('Revenue by region?');
    });
    expect(hook.result.current.ontologyUnavailable).toBe(false);
    expect(hook.result.current.error).toBe('Boom');
  });
});

describe('useDataChat — Deep research (DA4.16)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the mode and marks the pending answer as Deep research', async () => {
    const { stream, sending, assistant } = await setup('deep_research');
    expect(api.sendDataAgentMessage).toHaveBeenCalledWith('chat-1', 'What is revenue by region?', 'deep_research', undefined);
    expect(assistant().metadata?.mode).toBe('deep_research');
    await act(async () => {
      stream.push({ type: 'message_complete', content: 'Report', status: 'complete', metadata: { mode: 'deep_research' } });
      stream.close();
      await sending;
    });
  });

  it('sends Standard by default', async () => {
    const { stream, sending, assistant } = await setup();
    expect(api.sendDataAgentMessage).toHaveBeenCalledWith('chat-1', 'What is revenue by region?', 'standard', undefined);
    expect(assistant().metadata?.mode).toBeUndefined();
    await act(async () => {
      stream.push({ type: 'message_complete', content: 'Done', status: 'complete', metadata: {} });
      stream.close();
      await sending;
    });
  });

  it('"Answer now" calls the route once for the running answer', async () => {
    vi.mocked(api.answerResearchNow).mockResolvedValue({ messageId: 'a-1', status: 'stopping' });
    const { hook, stream, sending } = await setup('deep_research');
    await act(async () => {
      await hook.result.current.answerNow();
    });
    expect(api.answerResearchNow).toHaveBeenCalledWith('chat-1', 'a-1');
    expect(hook.result.current.answerNowState).toBe('stopping');
    await act(async () => {
      await hook.result.current.answerNow();
    });
    expect(api.answerResearchNow).toHaveBeenCalledTimes(1);
    await act(async () => {
      stream.push({ type: 'message_complete', content: 'Report', status: 'complete', metadata: { mode: 'deep_research' } });
      stream.close();
      await sending;
    });
  });

  it('"Answer now" on a run that is not running reads as not running', async () => {
    vi.mocked(api.answerResearchNow).mockRejectedValue(Object.assign(new Error('Not running'), { code: 'RESEARCH_NOT_RUNNING' }));
    const { hook, stream, sending } = await setup('deep_research');
    await act(async () => {
      await hook.result.current.answerNow();
    });
    expect(hook.result.current.answerNowState).toBe('not_running');
    await act(async () => {
      stream.push({ type: 'message_complete', content: 'Report', status: 'complete', metadata: {} });
      stream.close();
      await sending;
    });
  });
});

describe('useDataChat — the model of a question (#1394)', () => {
  const OPUS = { id: 'm-opus', name: 'Claude Opus' };
  const SONNET = { id: 'm-sonnet', name: 'Claude Sonnet' };
  const notice = { code: 'model_unavailable' as const, from: OPUS.name, to: SONNET.name };
  const refusal = Object.assign(new Error('Not yours'), { status: 403, code: 'MODEL_NOT_AVAILABLE' });
  const sentModels = () => vi.mocked(api.sendDataAgentMessage).mock.calls.map((call) => call[3]);

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.api.getAccessToken).mockReturnValue('token');
    vi.mocked(api.sendDataAgentMessage).mockResolvedValue({ userMessage: { id: 'u-1' }, assistantMessage: { id: 'a-1' } } as any);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function open(stored: Partial<DataChat> = {}) {
    vi.mocked(api.getDataChat).mockResolvedValue({ ...chat, model: SONNET, ...stored });
    const { result } = renderHook(() => useDataChat());
    await act(async () => {
      await result.current.loadChat('chat-1');
    });
    /** One question, answered with this metadata. */
    const ask = async (metadata: object = {}) => {
      const stream = controllableStream();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(stream.response));
      stream.push({ type: 'message_complete', content: 'Done', status: 'complete', metadata });
      stream.close();
      await act(async () => {
        await result.current.sendMessage('Q');
      });
    };
    return { result, ask };
  }

  it('names a model only after a choice, which holds for the next questions of the chat', async () => {
    const { result, ask } = await open();
    await ask();
    act(() => result.current.chooseModel(OPUS));
    await ask();
    await ask();
    expect(sentModels()).toEqual([undefined, 'm-opus', 'm-opus']);
    expect(result.current.chosenModel).toEqual(OPUS);
  });

  it('knows from the answer which model the next question goes to', async () => {
    const { result, ask } = await open();
    await ask({ answerModel: { ...OPUS, provider: 'Anthropic' } });
    expect(result.current.chat?.model).toEqual(OPUS);
  });

  it('shows the notice of the chat until the next question, whose answer does not bring it back', async () => {
    const { result, ask } = await open({ modelNotice: notice, messages: [{ id: 'old', role: 'user', content: 'Before' } as any] });
    expect(result.current.modelNotice).toEqual(notice);
    await ask({ answerModel: { ...SONNET, provider: 'Anthropic' }, modelNotice: notice });
    expect(result.current.modelNotice).toBeNull();
  });

  it('shows it after the first answer of a new chat, which home sends before anyone can read it', async () => {
    const { result, ask } = await open({ modelNotice: notice, messages: [] });
    await ask({ answerModel: { ...SONNET, provider: 'Anthropic' }, modelNotice: notice });
    expect(result.current.modelNotice).toEqual(notice);
    await ask({ answerModel: { ...SONNET, provider: 'Anthropic' } });
    expect(result.current.modelNotice).toBeNull();
  });

  it('shows the notice of an answer whose model was lost after the question was sent', async () => {
    const { result, ask } = await open();
    act(() => result.current.chooseModel(OPUS));
    await ask({ answerModel: { ...SONNET, provider: 'Anthropic' }, modelNotice: notice });
    expect(result.current.modelNotice).toEqual(notice);
    expect(result.current.chosenModel).toBeNull();
    await ask();
    expect(sentModels()).toEqual(['m-opus', undefined]);
    expect(result.current.modelNotice).toBeNull();
  });

  it('asks again without the chosen model when it was taken away, and says so', async () => {
    const { result, ask } = await open();
    act(() => result.current.chooseModel(OPUS));
    vi.mocked(api.sendDataAgentMessage).mockRejectedValueOnce(refusal);
    await ask();
    expect(sentModels()).toEqual(['m-opus', undefined]);
    expect(result.current.error).toBeNull();
    expect(result.current.messages.map((m) => m.content)).toEqual(['Q', 'Done']);
    await waitFor(() => expect(result.current.modelNotice).toEqual(notice));
    expect(result.current.chosenModel).toBeNull();
  });

  it('keeps the notice when the question could not be sent', async () => {
    const { result, ask } = await open({ modelNotice: notice });
    vi.mocked(api.sendDataAgentMessage).mockRejectedValue(Object.assign(new Error('Boom'), { status: 500 }));
    await ask();
    expect(result.current.error).toBe('Boom');
    expect(result.current.modelNotice).toEqual(notice);
  });
});

describe('useDataChat — the web search switch (#1450)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    ['unset (null)', null, false],
    ['not told by the API', undefined, false],
    ['on', true, false],
    ['off', false, true],
  ])('toggling a chat with web search %s sends the opposite of what it reads as', async (_name, stored, sent) => {
    vi.mocked(api.getDataChat).mockResolvedValue({ ...chat, webSearchEnabled: stored });
    const { result } = renderHook(() => useDataChat());
    await act(async () => {
      await result.current.loadChat('chat-1');
    });
    await act(async () => {
      await result.current.toggleWebSearch();
    });
    expect(api.updateDataChat).toHaveBeenCalledWith('chat-1', { webSearchEnabled: sent });
    expect(result.current.chat?.webSearchEnabled).toBe(sent);
  });
});
