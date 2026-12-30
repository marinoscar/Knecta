/** Sending the files of a context draft and following their reading (#1337). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../../services/api';
import { createContextDraft, type ContextDraft } from '../contextDraft';
import { discardUploads, followReading, removePart, retryUpload, uploadFiles } from '../contextUploads';
import { fakeOwner, fileStatus } from './fileFixtures';

const files = (...names: string[]) => names.map((name) => new File(['x'], name));
const phases = (draft: ContextDraft) => draft.added().map((p) => p.upload?.phase);
const names = (mock: { mock: { calls: [File, ...unknown[]][] } }) => mock.mock.calls.map(([file]) => file.name);
/** Lets the sends that can go on, go on. */
const flush = () => vi.advanceTimersByTimeAsync(0);

/** Uploads that end when the test says so. */
function heldUploads(owner: ReturnType<typeof fakeOwner>) {
  const ends = new Map<string, (error?: unknown) => void>();
  owner.upload.mockImplementation(
    (file) =>
      new Promise((resolve, reject) => {
        ends.set(file.name, (error) => (error ? reject(error) : resolve({ fileId: `id-${file.name}` })));
      }),
  );
  return async (name: string, error?: unknown) => {
    ends.get(name)!(error);
    await flush();
  };
}

const tooMany = (retryAfterSeconds?: number) => new ApiError('Too many', 429, 'RATE_LIMITED', retryAfterSeconds ? { retryAfterSeconds } : undefined);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('sending', () => {
  it('sends three at a time, the next one as one ends, in the order they were added', async () => {
    const draft = createContextDraft();
    const owner = fakeOwner();
    const end = heldUploads(owner);
    uploadFiles(draft, owner, files('a.md', 'b.md', 'c.md', 'd.md', 'e.md'));
    expect(names(owner.upload)).toEqual(['a.md', 'b.md', 'c.md']);
    expect(phases(draft)).toEqual(['sending', 'sending', 'sending', 'waiting', 'waiting']);
    await end('b.md');
    expect(names(owner.upload)).toEqual(['a.md', 'b.md', 'c.md', 'd.md']);
    expect(draft.added()[1]).toMatchObject({ id: 'id-b.md', upload: { phase: 'reading' } });
  });

  it('keeps the file waiting after a 429 and goes on after the time the API says', async () => {
    const draft = createContextDraft();
    const owner = fakeOwner();
    owner.upload.mockRejectedValueOnce(tooMany(7));
    uploadFiles(draft, owner, files('a.md'));
    await flush();
    expect(phases(draft)).toEqual(['waiting']);
    await vi.advanceTimersByTimeAsync(6999);
    // Nothing new is sent during the pause either
    uploadFiles(draft, owner, files('b.md'));
    await flush();
    expect(owner.upload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(names(owner.upload)).toEqual(['a.md', 'a.md', 'b.md']);
    expect(phases(draft)).toEqual(['reading', 'reading']);
  });

  it('waits 30 seconds after a 429 that does not say how long', async () => {
    const draft = createContextDraft();
    const owner = fakeOwner();
    owner.upload.mockRejectedValueOnce(tooMany());
    uploadFiles(draft, owner, files('a.md'));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(owner.upload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(owner.upload).toHaveBeenCalledTimes(2);
  });

  it.each([
    [413, undefined, /larger than Knecta takes/, false],
    [422, 'UNSUPPORTED_TYPE', /cannot read this type/, false],
    [409, 'CONTEXT_FILE_LIMIT', /as many files as it can hold\. Remove one/, true],
    [500, undefined, /^Server broke$/, true],
  ])('says why a %i %s upload failed and whether it can be tried again', async (status, code, words, canRetry) => {
    const draft = createContextDraft();
    const owner = fakeOwner();
    owner.upload.mockRejectedValueOnce(new ApiError('Server broke', status, code));
    uploadFiles(draft, owner, files('a.md'));
    await flush();
    const [part] = draft.added();
    expect(part.upload).toMatchObject({ phase: 'failed', canRetry, error: expect.stringMatching(words) });
    expect(draft.writes()).toEqual([]);
  });

  it('sends a failed file again on retry', async () => {
    const draft = createContextDraft();
    const owner = fakeOwner();
    owner.upload.mockRejectedValueOnce(new ApiError('Server broke', 500));
    uploadFiles(draft, owner, files('a.md'));
    await flush();
    retryUpload(draft, owner, draft.added()[0]);
    await flush();
    expect(names(owner.upload)).toEqual(['a.md', 'a.md']);
    expect(draft.added()[0]).toMatchObject({ id: 'id-a.md', upload: { phase: 'reading' } });
  });
});

describe('following the reading', () => {
  async function uploaded(owner = fakeOwner(), ...list: string[]) {
    const draft = createContextDraft();
    uploadFiles(draft, owner, files(...list));
    await flush();
    return draft;
  }

  it('records how far it is, then the facts, and saves the file by its id', async () => {
    const owner = fakeOwner();
    const draft = await uploaded(owner, 'manual.pdf');
    owner.status.mockResolvedValueOnce(fileStatus({ pages: 214, pagesRead: 12 }));
    await followReading(draft, owner);
    expect(draft.added()[0].upload).toMatchObject({ phase: 'reading', queued: false, pagesRead: 12 });
    expect(draft.writes()).toEqual([]);
    owner.status.mockResolvedValueOnce(fileStatus({ pages: 214, readStatus: 'read', chars: 90, words: 20 }));
    await followReading(draft, owner);
    expect(draft.added()[0]).toMatchObject({ upload: { phase: 'done' }, facts: { pages: 214, words: 20, readStatus: 'read' } });
    expect(draft.writes()).toEqual([{ id: 'id-manual.pdf' }]);
    expect(draft.measurable().readCharacters).toBe(90);
  });

  it('takes a 404 as a file that must be uploaded again, and asks about the others', async () => {
    const owner = fakeOwner();
    const draft = await uploaded(owner, 'a.md', 'b.md');
    owner.status.mockRejectedValueOnce(new ApiError('gone', 404, 'CONTEXT_FILE_NOT_FOUND'));
    await followReading(draft, owner);
    expect(draft.added()[0]).toMatchObject({ id: undefined, upload: { phase: 'failed', canRetry: true, error: 'Knecta no longer has the file.' } });
    expect(phases(draft)).toEqual(['failed', 'done']);
  });

  it('rejects when a file could not be asked about, and keeps reading it', async () => {
    const owner = fakeOwner();
    const draft = await uploaded(owner, 'a.md');
    owner.status.mockRejectedValueOnce(new ApiError('down', 503));
    await expect(followReading(draft, owner)).rejects.toMatchObject({ status: 503 });
    expect(phases(draft)).toEqual(['reading']);
  });
});

describe('removing and discarding', () => {
  it('takes back the uploaded files on cancel, the one still on its way when it arrives', async () => {
    const draft = createContextDraft([{ id: 'p-1', kind: 'file', title: 'stored.md', text: 'x' }]);
    const owner = fakeOwner();
    const end = heldUploads(owner);
    uploadFiles(draft, owner, files('a.md', 'b.md', 'c.md', 'd.md', 'e.md'));
    await end('a.md');
    discardUploads(draft, owner);
    // A stored file is not an upload and stays
    expect(draft.added().map((p) => p.title)).toEqual(['stored.md']);
    expect(owner.remove.mock.calls).toEqual([['id-a.md']]);
    await end('b.md');
    expect(owner.remove.mock.calls).toEqual([['id-a.md'], ['id-b.md']]);
    // d started when a ended; e still waited, and is never sent
    await end('c.md');
    await end('d.md');
    expect(names(owner.upload)).toEqual(['a.md', 'b.md', 'c.md', 'd.md']);
    expect(owner.remove).toHaveBeenCalledTimes(4);
  });

  it('removes a stored file only from the draft, so that the save takes it away', () => {
    const draft = createContextDraft([{ id: 'p-1', kind: 'file', title: 'stored.md', text: 'x' }]);
    const owner = fakeOwner();
    removePart(draft, owner, draft.added()[0]);
    expect(owner.remove).not.toHaveBeenCalled();
    expect(draft.writes()).toEqual([]);
  });

  it('a file that cannot be taken back breaks nothing', async () => {
    const draft = createContextDraft();
    const owner = fakeOwner();
    owner.remove.mockRejectedValue(new ApiError('down', 503));
    uploadFiles(draft, owner, files('a.md'));
    await flush();
    discardUploads(draft, owner);
    await flush();
    expect(draft.added()).toEqual([]);
  });
});
