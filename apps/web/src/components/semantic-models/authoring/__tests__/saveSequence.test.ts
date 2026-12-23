import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiError } from '../../../../services/api';
import { bulkElements, recheckElement, reviewElement, type ModelElement } from '../../../../services/semanticModelElements';
import { runSaveSequence } from '../saveSequence';

vi.mock('../../../../services/semanticModelElements', async (original) => ({
  ...(await original<typeof import('../../../../services/semanticModelElements')>()),
  recheckElement: vi.fn(),
  reviewElement: vi.fn(),
  bulkElements: vi.fn(),
}));

const el = (over: Partial<ModelElement> = {}) =>
  ({ id: 'r1', kind: 'relationship', name: 'a_to_b', reviewStatus: 'needs_review', checkStatus: 'not_checked', ...over }) as ModelElement;
const stale = () => new ApiError('stale', 409, 'MODEL_VERSION_STALE');
const calls: string[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.mocked(recheckElement).mockReset().mockImplementation(async (_m, id, v) => {
    calls.push(`recheck ${id} ${v}`);
    return { element: el({ id, checkStatus: 'passed' }), modelVersion: v + 1 } as never;
  });
  vi.mocked(reviewElement).mockReset().mockImplementation(async (_m, id, _s, v) => {
    calls.push(`accept ${id} ${v}`);
    return { modelVersion: v + 1 } as never;
  });
  vi.mocked(bulkElements).mockReset().mockImplementation(async (_m, body, v) => {
    calls.push(`bulk ${(body as { ids: string[] }).ids.length} ${v}`);
    return { modelVersion: v + 1 } as never;
  });
});

const write = vi.fn(async (v: number) => {
  calls.push(`write ${v}`);
  return { modelVersion: v + 1, element: el() };
});

describe('runSaveSequence', () => {
  it('writes, rechecks, then accepts, each with the version of the answer before', async () => {
    const steps: string[] = [];
    const out = await runSaveSequence({ modelId: 'm', modelVersion: 7, write, accept: true, onStep: (s) => steps.push(s) });
    expect(calls).toEqual(['write 7', 'recheck r1 8', 'accept r1 9']);
    expect(steps).toEqual(['write', 'check', 'accept']);
    expect(out).toMatchObject({ stored: true, accepted: true, complete: true, message: 'a_to_b saved and accepted', modelVersion: 10 });
  });

  it('a plain save rechecks and leaves the element at needs review', async () => {
    const out = await runSaveSequence({ modelId: 'm', modelVersion: 1, write, accept: false });
    expect(calls).toEqual(['write 1', 'recheck r1 2']);
    expect(out).toMatchObject({ accepted: false, complete: true, message: 'a_to_b saved' });
    expect(out.element.reviewStatus).toBe('needs_review');
  });

  it('throws when the write fails and sends nothing else', async () => {
    await expect(runSaveSequence({ modelId: 'm', modelVersion: 1, write: async () => Promise.reject(stale()), accept: true })).rejects.toThrow('stale');
    expect(calls).toEqual([]);
  });

  it('says what was saved when the recheck fails, and does not go on after a stale answer', async () => {
    vi.mocked(recheckElement).mockRejectedValue(stale());
    const out = await runSaveSequence({ modelId: 'm', modelVersion: 1, write, accept: true });
    expect(reviewElement).not.toHaveBeenCalled();
    expect(out).toMatchObject({ stored: true, accepted: false, complete: false });
    expect(out.message).toBe('a_to_b was saved. The check result of a_to_b could not be stored: someone else changed the model in the meantime. It was not accepted.');
  });

  it('does not accept a relationship whose check failed on the second run', async () => {
    vi.mocked(recheckElement).mockResolvedValue({ element: el({ checkStatus: 'failed' }), modelVersion: 3 } as never);
    const out = await runSaveSequence({ modelId: 'm', modelVersion: 1, write, accept: true });
    expect(reviewElement).not.toHaveBeenCalled();
    expect(out.message).toBe('a_to_b was saved. It was not accepted: its check failed when it ran again.');
  });

  it('words a refused acceptance (409 RELATIONSHIP_NOT_PROVEN)', async () => {
    vi.mocked(reviewElement).mockRejectedValue(new ApiError('no', 409, 'RELATIONSHIP_NOT_PROVEN', { keys: ['a_to_b'] }));
    const out = await runSaveSequence({ modelId: 'm', modelVersion: 1, write, accept: true });
    expect(out.message).toBe('a_to_b was saved. It was not accepted: The data does not support a_to_b, so it cannot be accepted. Change its columns and check it again.');
  });

  it('says the server did not answer for a network failure', async () => {
    vi.mocked(recheckElement).mockRejectedValue(new TypeError('fetch failed'));
    const out = await runSaveSequence({ modelId: 'm', modelVersion: 1, write, accept: false });
    expect(out.message).toContain('the server did not answer');
  });

  it('only accepts a stored element when there is no write', async () => {
    const out = await runSaveSequence({ modelId: 'm', modelVersion: 4, element: el({ checkStatus: 'passed' }), accept: true });
    expect(out).toMatchObject({ stored: false, accepted: true, complete: true });
    expect(out.message).toBe('a_to_b accepted');
    await expect(runSaveSequence({ modelId: 'm', modelVersion: 4, accept: true })).rejects.toThrow('needs the stored element');
  });

  it('accepts a new dataset with its fields and passed relationships, and names the ones left out', async () => {
    vi.mocked(recheckElement).mockImplementation(async (_m, id, v) => ({ element: el({ id, checkStatus: id === 'r2' ? 'failed' : 'passed' }), modelVersion: v + 1 }) as never);
    const out = await runSaveSequence({
      modelId: 'm',
      modelVersion: 1,
      accept: true,
      write: async () => ({
        modelVersion: 2,
        element: el({ id: 'd', kind: 'dataset', name: 'stores' }),
        fields: [el({ id: 'f', kind: 'field' })],
        relationships: [el({ id: 'r1' }), el({ id: 'r2' })],
      }),
    });
    expect(vi.mocked(bulkElements).mock.calls[0][1]).toEqual({ action: 'accept', ids: ['d', 'f', 'r1'] });
    expect(out.message).toBe('stores was saved and accepted. 1 relationship was not accepted, because the check did not pass.');
    expect(out.written.relationships?.map((r) => r.reviewStatus)).toEqual(['accepted', 'needs_review']);
  });

  it('sends a large acceptance in parts of 1000', async () => {
    const fields = Array.from({ length: 1500 }, (_, i) => el({ id: `f${i}`, kind: 'field' }));
    await runSaveSequence({ modelId: 'm', modelVersion: 1, accept: true, write: async () => ({ modelVersion: 2, element: el({ id: 'd', kind: 'dataset' }), fields }) });
    expect(calls).toEqual(['bulk 1000 2', 'bulk 501 3']);
  });
});
