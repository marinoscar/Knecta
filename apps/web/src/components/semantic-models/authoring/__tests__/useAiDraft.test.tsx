import { describe, it, expect } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { useAiAvailable, useAiDraft } from '../useAiDraft';

const providers = (list: unknown[] | 'error') =>
  server.use(
    http.get('*/api/llm/providers', () =>
      list === 'error' ? HttpResponse.json({ message: 'no' }, { status: 500 }) : HttpResponse.json({ data: { providers: list } }),
    ),
  );
const draft = (name: string) => ({ drafts: [{ fragment: { name }, reason: '' }], dropped: [], contextUsed: 'none', traceId: null });

describe('useAiAvailable', () => {
  it('is false without an enabled provider and true with one', async () => {
    providers([{ type: 'openai', enabled: false }]);
    const none = renderHook(() => useAiAvailable(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(none.result.current).toBe(false);
    providers([{ type: 'openai', enabled: true }]);
    const one = renderHook(() => useAiAvailable(true));
    await waitFor(() => expect(one.result.current).toBe(true));
  });

  it('is false without write permission', async () => {
    providers([{ type: 'openai', enabled: true }]);
    const h = renderHook(() => useAiAvailable(false));
    await new Promise((r) => setTimeout(r, 30));
    expect(h.result.current).toBe(false);
  });

  it('keeps the button when the list cannot be read', async () => {
    providers('error');
    const h = renderHook(() => useAiAvailable(true));
    await waitFor(() => expect(h.result.current).toBe(true));
  });
});

describe('useAiDraft', () => {
  it('returns the answer, and words a failure', async () => {
    server.use(http.post('*/api/semantic-models/m/elements/draft', () => HttpResponse.json({ data: draft('a') })));
    const h = renderHook(() => useAiDraft('m'));
    await act(async () => {
      expect((await h.result.current.ask({ kind: 'relationship' }))?.drafts).toHaveLength(1);
    });
    expect(h.result.current.result?.drafts[0].fragment.name).toBe('a');
    server.use(http.post('*/api/semantic-models/m/elements/draft', () => HttpResponse.json({ code: 'DRAFT_FAILED', message: 'x' }, { status: 502 })));
    await act(async () => {
      expect(await h.result.current.ask({ kind: 'relationship' })).toBeNull();
    });
    expect(h.result.current.error).toMatch(/could not be reached/);
    expect(h.result.current.result).toBeNull();
    expect(h.result.current.loading).toBe(false);
  });

  it('drops an older answer and one that arrives after reset', async () => {
    const waiting: (() => void)[] = [];
    let n = 0;
    server.use(
      http.post('*/api/semantic-models/m/elements/draft', async () => {
        const name = `d${++n}`;
        await new Promise<void>((r) => waiting.push(r));
        return HttpResponse.json({ data: draft(name) });
      }),
    );
    const h = renderHook(() => useAiDraft('m'));
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => void (first = h.result.current.ask({ kind: 'relationship' })));
    await waitFor(() => expect(waiting).toHaveLength(1));
    act(() => void (second = h.result.current.ask({ kind: 'relationship' })));
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => {
      waiting[1]();
      await second;
      waiting[0]();
      expect(await first).toBeNull();
    });
    expect(h.result.current.result?.drafts[0].fragment.name).toBe('d2');

    act(() => void (first = h.result.current.ask({ kind: 'relationship' })));
    await waitFor(() => expect(waiting).toHaveLength(3));
    act(() => h.result.current.reset());
    await act(async () => {
      waiting[2]();
      expect(await first).toBeNull();
    });
    expect(h.result.current).toMatchObject({ result: null, loading: false, error: null });
  });
});
