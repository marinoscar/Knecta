/**
 * #817: an answer whose stream is lost, or that was already being written when
 * the chat was opened, is followed by reading the chat again; state is kept per
 * chat; Stop reaches the server.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDataChat } from '../../hooks/useDataChat';
import { answerErrorText } from '../../components/data-agent/answerError';
import * as api from '../../services/api';
import { ApiError } from '../../services/http';
const notify = vi.fn();
vi.mock('../../services/api', () => ({ getDataChat: vi.fn(), sendDataAgentMessage: vi.fn(), updateDataChat: vi.fn(), answerResearchNow: vi.fn(), stopDataAgentAnswer: vi.fn(), api: { getAccessToken: vi.fn(() => 't') } }));
vi.mock('../../contexts/NotificationContext', () => ({ useNotifications: () => ({ notify }) }));
const enc = new TextEncoder();
function stream() {
  let c!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(x) { c = x; } });
  return { res: { ok: true, status: 200, body } as unknown as Response, push: (e: object) => c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)), close: () => c.close(), fail: () => c.error(new TypeError('network error')) };
}
/* eslint-disable @typescript-eslint/no-explicit-any */
const mk = (id: string, messages: any[] = [], name = id): any => ({ id, name, ontologyId: 'o', ownerId: 'u', createdAt: '2026-01-01T00:00:00Z', updatedAt: '', messages });
const db: Record<string, any> = {};
const u = (c: string) => ({ id: `u-${c}`, chatId: c, role: 'user', content: 'Q', status: 'complete', createdAt: '' });
const a = (c: string, x: object) => ({ id: `a-${c}`, chatId: c, role: 'assistant', content: '', status: 'generating', metadata: { claimed: true }, createdAt: '2026-01-01T00:00:00Z', ...x });
let fetchMock: any;
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers();
  db.A = mk('A'); db.B = mk('B');
  vi.mocked(api.getDataChat).mockImplementation(async (id) => { if (db[id] instanceof Error) throw db[id]; return db[id]; });
  vi.mocked(api.sendDataAgentMessage).mockImplementation(async (id) => ({ userMessage: { id: `u-${id}` }, assistantMessage: { id: `a-${id}` } }));
  vi.mocked(api.stopDataAgentAnswer).mockResolvedValue({ status: 'stopping' });
  fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
async function open(id: string) { const h = renderHook(() => useDataChat()); await act(async () => { await h.result.current.loadChat(id); }); return h; }
const ask = async (h: any) => { act(() => { void h.result.current.sendMessage('Q'); }); await tick(); };
describe('useDataChat: catching up with an answer (#817)', () => {
  it.each(['fail', 'close'] as const)('a stream that ends early (%s) is followed until the stored answer is there', async (how) => {
    const s = stream(); fetchMock.mockResolvedValue(s.res);
    const h = await open('A'); await ask(h);
    s.push({ type: 'message_chunk', content: 'Half' }); await tick(); s[how](); await tick();
    const last = () => h.result.current.messages[1];
    expect(h.result.current).toMatchObject({ connectionLost: true, isStreaming: true, error: null });
    expect(last()).toMatchObject({ content: 'Half', status: 'generating' });
    db.A = mk('A', [u('A'), a('A', {})]); await tick(3000);
    expect(last().content).toBe('Half');
    db.A = mk('A', [u('A'), a('A', { content: 'Full', status: 'complete', metadata: { followUps: [1] } })], 'New'); await tick(3000);
    expect(h.result.current).toMatchObject({ connectionLost: false, isStreaming: false, error: null });
    expect(last()).toMatchObject({ content: 'Full', status: 'complete' });
    expect(h.result.current.chat?.name).toBe('New');
    expect(notify).toHaveBeenCalledTimes(1); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('follows an answer refused with ANSWER_IN_PROGRESS, and sends again a request that never arrived', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: 'ANSWER_IN_PROGRESS', message: 'x' }), { status: 409, headers: { 'Content-Type': 'application/json' } }));
    let h = await open('A'); await ask(h);
    expect(h.result.current).toMatchObject({ connectionLost: true, error: null });
    h.unmount();
    fetchMock.mockReset(); const s = stream(); fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(s.res);
    h = await open('B'); await ask(h);
    expect(h.result.current).toMatchObject({ connectionLost: true, error: null });
    db.B = mk('B', [u('B'), a('B', { metadata: {} })]); await tick(3000); await tick();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(h.result.current).toMatchObject({ connectionLost: false, isStreaming: true });
    s.push({ type: 'message_complete', content: 'Done', metadata: {} }); s.close(); await tick();
    expect(h.result.current).toMatchObject({ isStreaming: false, connectionLost: false });
  });
  it('follows an answer found on opening, says when polls fail, and ends for a deleted chat', async () => {
    db.A = mk('A', [u('A'), a('A', {})]);
    const h = await open('A');
    expect(h.result.current).toMatchObject({ isStreaming: true, connectionLost: false });
    db.A = new ApiError('down', 0, undefined, undefined, 'network' as any); await tick(25000);
    expect(h.result.current.connectionLost).toBe(true);
    db.A = Object.assign(new Error('Chat not found'), { status: 404 }); await tick(20000);
    expect(h.result.current).toMatchObject({ isStreaming: false, connectionLost: false, error: 'Chat not found' });
  });
  it('keeps each chat its own answer and error; leaving the page closes the streams without stopping them', async () => {
    const sa = stream(); const sb = stream(); const signals: AbortSignal[] = [];
    fetchMock.mockImplementation(async (url: string, i: any) => { signals.push(i.signal); return url.includes('/A/') ? sa.res : sb.res; });
    const h = await open('A'); await ask(h);
    await act(async () => { await h.result.current.loadChat('B'); });
    expect(h.result.current).toMatchObject({ isStreaming: false, messages: [], streamEvents: [] });
    await ask(h);
    sa.push({ type: 'message_chunk', content: 'aa' }); sb.push({ type: 'message_chunk', content: 'bb' }); await tick(60);
    expect(h.result.current.messages[1].content).toBe('bb');
    sa.push({ type: 'message_error', message: 'A broke' }); sa.close(); await tick();
    expect(h.result.current).toMatchObject({ error: null, isStreaming: true });
    await act(async () => { await h.result.current.loadChat('A'); });
    expect(h.result.current).toMatchObject({ isStreaming: false, error: 'A broke' });
    h.unmount(); expect(signals[1].aborted).toBe(true); expect(api.stopDataAgentAnswer).not.toHaveBeenCalled();
  });
  it('goes on following when Stop fails, and takes the stored answer when nothing runs', async () => {
    const s = stream(); fetchMock.mockResolvedValue(s.res);
    const h = await open('A'); await ask(h);
    vi.mocked(api.stopDataAgentAnswer).mockRejectedValueOnce(new TypeError('x'));
    act(() => h.result.current.cancelStream());
    expect(h.result.current.messages[1].status).toBe('cancelled');
    await tick();
    expect(h.result.current).toMatchObject({ isStreaming: true, connectionLost: true });
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    vi.mocked(api.stopDataAgentAnswer).mockRejectedValueOnce(Object.assign(new Error('x'), { status: 409, code: 'ANSWER_NOT_RUNNING' }));
    db.A = mk('A', [u('A'), a('A', { content: 'Full', status: 'complete' })]);
    act(() => h.result.current.cancelStream()); await tick();
    expect(h.result.current).toMatchObject({ isStreaming: false, connectionLost: false });
    expect(h.result.current.messages[1]).toMatchObject({ content: 'Full', status: 'complete' });
  });

  it('Stop asks the server first, then closes the request', async () => {
    const s = stream(); fetchMock.mockResolvedValue(s.res);
    const h = await open('A'); await ask(h);
    s.push({ type: 'message_chunk', content: 'Half' }); await tick(60);
    let release!: (v: { status: 'stopping' }) => void;
    vi.mocked(api.stopDataAgentAnswer).mockReturnValueOnce(new Promise((r) => { release = r; }));
    act(() => h.result.current.cancelStream());
    expect(api.stopDataAgentAnswer).toHaveBeenCalledWith('A', 'a-A');
    expect(h.result.current).toMatchObject({ isStreaming: false, error: null });
    expect(h.result.current.messages[1]).toMatchObject({ content: 'Half', status: 'cancelled' });
    const { signal } = fetchMock.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    await act(async () => { release({ status: 'stopping' }); });
    expect(signal.aborted).toBe(true);
  });

  it('shows the stored activity that is newer than the dropped stream', async () => {
    const s = stream(); fetchMock.mockResolvedValue(s.res);
    const h = await open('A'); await ask(h);
    s.push({ type: 'activity', phase: 'router', kind: 'context_read', atMs: 100 }); await tick(); s.fail(); await tick();
    db.A = mk('A', [u('A'), a('A', { metadata: { claimed: true, activity: [
      { phase: 'router', kind: 'context_read', atMs: 100 },
      { phase: 'sql_builder', kind: 'llm_sent', detail: { callIndex: 1 }, atMs: 4000 },
    ] } })]);
    await tick(3000);
    expect(h.result.current.streamEvents.map((e) => e.phase)).toEqual(['router', 'sql_builder']);
  });

  it('marks the answer failed with the words of its code, not the code', async () => {
    db.A = mk('A', [u('A'), a('A', {})]);
    const h = await open('A');
    db.A = mk('A', [u('A'), a('A', { status: 'failed', content: 'x', metadata: { error: 'setup_failed' } })]);
    await tick(3000);
    expect(h.result.current).toMatchObject({ isStreaming: false, error: answerErrorText('setup_failed') });
  });
});
