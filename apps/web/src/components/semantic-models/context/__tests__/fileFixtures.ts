/** A context file owner and file statuses for the tests of the files of a context (#1337). */
import { vi } from 'vitest';
import type { ContextFileOwner, ContextFileStatus } from '../../../../services/semanticModelContextFiles';

export function fileStatus(over: Partial<ContextFileStatus> = {}): ContextFileStatus {
  return {
    fileId: 'f-1',
    jobId: 'job-1',
    staged: true,
    kind: 'file',
    fileName: 'manual.pdf',
    mime: 'application/pdf',
    bytes: 2048,
    pages: null,
    pagesRead: null,
    pagesWithoutText: null,
    chars: null,
    words: null,
    readStatus: null,
    readCode: null,
    progress: null,
    ...over,
  };
}

/** Every file is taken at once, gets the id `id-<name>` and is read at once, unless a test says otherwise. */
export function fakeOwner() {
  return {
    upload: vi.fn<ContextFileOwner['upload']>(async (file) => ({ fileId: `id-${file.name}` })),
    status: vi.fn<ContextFileOwner['status']>(async (fileId) => fileStatus({ fileId, fileName: fileId.slice(3), readStatus: 'read', chars: 10, words: 2 })),
    remove: vi.fn<ContextFileOwner['remove']>(async () => undefined),
  };
}
