import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { api, ApiError } from '../../../../services/api';
import { createContextDraft, draftOfText, type ContextDraft } from '../contextDraft';
import { MEASURE_DELAY_MS, useContextMeasure, withReadFiles, type MeasureScope } from '../useContextMeasure';

const answer = (over: Record<string, unknown> = {}) => ({
  characters: 5,
  tokensEstimate: 2,
  estimateMethod: 'characters_per_4',
  modelWindowTokens: 1000,
  share: 0.002,
  fitsOneCall: true,
  perRunCalls: null,
  perRunTokensEstimate: null,
  ...over,
});

let post: MockInstance;
/** Requests that have not been answered yet. */
let open: { body: { parts: { text: string }[] }; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  open = [];
  post = vi.spyOn(api, 'post').mockImplementation(((_url: string, body: never) => new Promise((resolve, reject) => open.push({ body, resolve, reject }))) as never);
});
afterEach(() => {
  post.mockRestore();
  vi.useRealTimers();
});

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const reply = (i: number, over?: Record<string, unknown>) => act(async () => open[i].resolve(answer(over)));
const refuse = (i: number, err: unknown) => act(async () => open[i].reject(err));
const type = (draft: ContextDraft, text: string) => act(() => draft.setText(text));
const hook = (draft: ContextDraft, scope?: MeasureScope) => renderHook(() => useContextMeasure(draft, scope));

describe('measuring a context', () => {
  it('asks nothing for an empty context', async () => {
    const { result } = hook(createContextDraft());
    await wait(5000);
    expect(post).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ status: 'empty', measure: null, over: false });
  });

  it('asks once when typing rests, never per key stroke', async () => {
    const draft = createContextDraft();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useContextMeasure(draft, { tables: 2, columns: 30 });
    });
    for (const text of ['A', 'Am', 'Amo', 'Amou', 'Amoun', 'Amount']) {
      await type(draft, text);
      await wait(MEASURE_DELAY_MS - 1);
    }
    expect(post).not.toHaveBeenCalled();
    const rendersWhileTyping = renders;
    await type(draft, 'Amounts');
    expect(renders).toBeLessThanOrEqual(rendersWhileTyping + 1);
    await wait(MEASURE_DELAY_MS);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/semantic-models/context/measure', { parts: [{ kind: 'text', title: '', text: 'Amounts' }], tables: 2, columns: 30 });
    expect(result.current.status).toBe('measuring');
    await reply(0);
    expect(result.current).toMatchObject({ status: 'measured', measure: answer(), over: false });
  });

  it('waits longer before it sends a large text', async () => {
    const draft = createContextDraft();
    hook(draft);
    await type(draft, 'a'.repeat(200_001));
    await wait(1999);
    expect(post).not.toHaveBeenCalled();
    await wait(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('keeps one request at a time and then asks about what is written now', async () => {
    const draft = draftOfText('first');
    const { result } = hook(draft);
    expect(post).toHaveBeenCalledTimes(1);
    await type(draft, 'second');
    await wait(MEASURE_DELAY_MS);
    await type(draft, 'third');
    await wait(MEASURE_DELAY_MS);
    expect(post).toHaveBeenCalledTimes(1);
    await reply(0);
    expect(post).toHaveBeenCalledTimes(2);
    expect(open[1].body.parts[0].text).toBe('third');
    expect(result.current.status).toBe('measuring');
    await reply(1, { tokensEstimate: 9 });
    expect(result.current).toMatchObject({ status: 'measured', measure: { tokensEstimate: 9 } });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('settle answers only for the text as it is written now', async () => {
    const draft = draftOfText('first');
    const { result } = hook(draft);
    await type(draft, 'second');
    let settled: unknown;
    await act(async () => void result.current.settle().then((s) => (settled = s)));
    await reply(0);
    expect(settled).toBeUndefined();
    await reply(1, { fitsOneCall: false });
    expect(settled).toMatchObject({ status: 'measured', measure: { fitsOneCall: false } });
    expect(result.current.over).toBe(true);
  });

  it('asks again when the tables change, and not again for the same text after a remount', async () => {
    const draft = draftOfText('text');
    const first = renderHook(({ columns }) => useContextMeasure(draft, { tables: 1, columns }), { initialProps: { columns: 3 } });
    await reply(0);
    first.rerender({ columns: 4 });
    expect(post).toHaveBeenCalledTimes(2);
    await reply(1);
    first.unmount();
    const again = hook(draft, { tables: 1, columns: 4 });
    expect(again.result.current.status).toBe('measured');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a server failure', new ApiError('boom', 500), 'The size of the context could not be checked. You can go on: the run checks it before it starts.'],
    ['a network failure', new TypeError('failed to fetch'), 'The size of the context could not be checked. You can go on: the run checks it before it starts.'],
    ['a 400 without fields', new ApiError('Send either parts or text', 400), 'The size of the context could not be checked. Send either parts or text'],
  ])('does not block after %s, says so, and can ask again', async (_name, error, words) => {
    const { result } = hook(draftOfText('text'));
    await refuse(0, error);
    expect(result.current).toMatchObject({ status: 'failed', error: words, over: false });
    await wait(60_000);
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => void result.current.retry());
    await reply(1);
    expect(result.current).toMatchObject({ status: 'measured', error: null });
  });

  describe('a 400 that names fields', () => {
    const unstorable = 'The text holds a character that cannot be stored.';
    const refusal = (...fields: unknown[]) => new ApiError('Validation failed: the API words', 400, 'BAD_REQUEST', { fields });
    const at = (path: string, message = unstorable) => ({ path, message, code: 'custom' });
    const files = () =>
      createContextDraft([
        { kind: 'text', title: '', text: 'main' },
        { kind: 'file', title: 'glossary.md', text: 'a' },
        { kind: 'file', title: 'codes.csv', text: 'b' },
      ]);

    it.each([
      ['the file', [at('parts.1.text')], `glossary.md: ${unstorable} Saving will be refused until this is corrected.`],
      ['every file with the same problem once', [at('parts.1.text'), at('parts.1.title'), at('parts.2.text')], `glossary.md, codes.csv: ${unstorable} Saving will be refused until this is corrected.`],
      ['a text that has no title', [at('parts.0.text')], `Text without a name: ${unstorable} Saving will be refused until this is corrected.`],
      ['what the API says when it is not about a part', [at('parts.1.text'), at('columns', 'Too big')], 'The size of the context could not be checked. Validation failed: the API words'],
      ['what the API says when the fields are of another shape', ['parts.1.text'], 'The size of the context could not be checked. Validation failed: the API words'],
      ['what the API says when no field is listed', [], 'The size of the context could not be checked. Validation failed: the API words'],
    ])('shows %s', async (_name, fields, words) => {
      const { result } = hook(files());
      await refuse(0, refusal(...fields));
      expect(result.current).toMatchObject({ status: 'failed', error: words });
    });
  });

  it.each([
    ['as long as the answer says', { retryAfterSeconds: 7 }, 7000],
    ['30 seconds when it does not say', undefined, 30_000],
  ])('after a 429 waits %s, then asks again by itself', async (_name, details, ms) => {
    const { result } = hook(draftOfText('text'));
    await refuse(0, new ApiError('slow down', 429, 'TOO_MANY_REQUESTS', details));
    expect(result.current).toMatchObject({ status: 'failed', error: 'Too many size checks in a short time. The size is checked again in a moment.' });
    await wait(ms - 1);
    expect(post).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(post).toHaveBeenCalledTimes(2);
    await reply(1);
    expect(result.current.status).toBe('measured');
  });

  describe('before Retry-After has passed', () => {
    const slowDown = () => new ApiError('slow down', 429, undefined, { retryAfterSeconds: 10 });

    it('asks nothing by itself when the text changes, then asks once about the newest text', async () => {
      const draft = draftOfText('first');
      const { result } = hook(draft);
      await refuse(0, slowDown());
      await type(draft, 'second');
      await wait(5000);
      await type(draft, 'third');
      await wait(4999);
      expect(post).toHaveBeenCalledTimes(1);
      await wait(1);
      expect(post).toHaveBeenCalledTimes(2);
      expect(open[1].body.parts[0].text).toBe('third');
      await reply(1);
      expect(result.current.status).toBe('measured');
      await wait(60_000);
      expect(post).toHaveBeenCalledTimes(2);
    });

    it('asks nothing by itself for a text that rested while the refused request was open', async () => {
      const draft = draftOfText('first');
      hook(draft);
      await type(draft, 'second');
      await wait(MEASURE_DELAY_MS);
      await refuse(0, slowDown());
      await wait(9999);
      expect(post).toHaveBeenCalledTimes(1);
      await wait(1);
      expect(post).toHaveBeenCalledTimes(2);
      expect(open[1].body.parts[0].text).toBe('second');
    });

    it('asks nothing by itself after a remount', async () => {
      const draft = draftOfText('text');
      const first = hook(draft);
      await refuse(0, slowDown());
      first.unmount();
      const again = hook(draft);
      expect(again.result.current.status).toBe('measuring');
      await wait(9999);
      expect(post).toHaveBeenCalledTimes(1);
      await wait(1);
      expect(post).toHaveBeenCalledTimes(2);
    });

    it('shows an emptied context as empty without waiting', async () => {
      const draft = draftOfText('text');
      const { result } = hook(draft);
      await refuse(0, slowDown());
      await type(draft, '');
      await wait(MEASURE_DELAY_MS);
      expect(result.current.status).toBe('empty');
      expect(post).toHaveBeenCalledTimes(1);
    });

    it.each(['retry', 'settle'] as const)('%s, asked for by the person, still asks at once', async (ask) => {
      const draft = draftOfText('first');
      const { result } = hook(draft);
      await refuse(0, slowDown());
      await type(draft, 'second');
      await act(async () => void result.current[ask]());
      expect(post).toHaveBeenCalledTimes(2);
      await reply(1);
      expect(result.current.status).toBe('measured');
      await wait(60_000);
      expect(post).toHaveBeenCalledTimes(2);
    });
  });

  it('stops asking once it is gone', async () => {
    const { unmount } = hook(draftOfText('text'));
    await refuse(0, new ApiError('slow down', 429, undefined, { retryAfterSeconds: 1 }));
    unmount();
    await wait(60_000);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not block when the window of the model is not known', async () => {
    const { result } = hook(draftOfText('text'));
    await reply(0, { modelWindowTokens: null, share: null, fitsOneCall: null });
    expect(result.current).toMatchObject({ status: 'measured', over: false });
  });
});

/** `limits` of a window of 1,000 tokens: whole up to 250, at most 400 of it in one call. */
const limits = (windowKnown = true) => ({ windowTokens: 1000, windowKnown, wholeTokens: 250, callTokens: 400 });

describe('a context that may be read in parts (#1339)', () => {
  const large = { mode: 'selected', tokensEstimate: 5000, share: 5, fitsOneCall: false };
  const measured = async (text: string, over: Record<string, unknown>) => {
    const { result } = hook(draftOfText(text));
    await reply(0, over);
    return result.current;
  };

  it('is not over however large it is, while the notes are within what one call may take', async () => {
    const meter = await measured('a'.repeat(1600), { ...large, limits: limits() });
    expect(meter).toMatchObject({ over: false, measure: { mode: 'selected', notesTokens: 400 } });
  });

  it('is over when the notes alone pass it, also in whole mode', async () => {
    const meter = await measured('a'.repeat(1601), { mode: 'whole', fitsOneCall: true, limits: limits() });
    expect(meter).toMatchObject({ over: true, measure: { notesTokens: 401 } });
  });

  it('blocks nothing when the window is only assumed', async () => {
    const meter = await measured('a'.repeat(1601), { ...large, modelWindowTokens: null, share: null, fitsOneCall: null, limits: limits(false) });
    expect(meter.over).toBe(false);
  });

  it('without limits: the notes of a large context must fit the window, a whole context as a whole', async () => {
    expect((await measured('a'.repeat(4000), large)).over).toBe(false);
    open = [];
    expect((await measured('a'.repeat(4001), large)).over).toBe(true);
    open = [];
    // An older API: no mode either
    expect((await measured('short', { fitsOneCall: false })).over).toBe(true);
  });

  describe('with files the API read', () => {
    const whole = (over: Record<string, unknown> = {}) => ({ ...answer({ characters: 0, perRunCalls: 10, perRunTokensEstimate: 0 }), mode: 'whole' as const, limits: limits(), ...over });

    it('stays whole up to the threshold, and is read in parts above it', () => {
      expect(withReadFiles(whole(), 1000)).toMatchObject({ mode: 'whole', tokensEstimate: 250, perRunTokensEstimate: 2500 });
      expect(withReadFiles(whole(), 1004)).toMatchObject({ mode: 'selected', tokensEstimate: 251 });
    });

    it('takes the threshold from `limits`, else a quarter of the window, else does not say', () => {
      expect(withReadFiles(whole({ limits: { ...limits(), wholeTokens: 900 } }), 2000).mode).toBe('whole');
      expect(withReadFiles(whole({ limits: undefined }), 1004).mode).toBe('selected');
      expect(withReadFiles(whole({ limits: undefined, modelWindowTokens: null }), 1004).mode).toBeNull();
    });

    it('counts per run no more than one call may read', () => {
      expect(withReadFiles(whole(), 8000).perRunTokensEstimate).toBe(4000);
    });

    it('leaves the mode of an older API unsaid', () => {
      expect(withReadFiles(whole({ mode: undefined, limits: undefined }), 8000)).not.toHaveProperty('mode', 'selected');
    });
  });
});
