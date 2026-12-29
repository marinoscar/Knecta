/**
 * Files of a generation context, read by the API (#1337):
 *
 * - `POST /semantic-models/:id/context/files` takes one file and answers 202;
 *   it is read in the background. The editor sends it with `staged=true`: the
 *   file belongs to no context until a `PUT .../context` names its id, and one
 *   that is never saved is deleted after 24 hours.
 * - `GET .../context/files/:fileId` says how far the reading is.
 * - `DELETE .../context/files/:fileId` removes it and stops the reading.
 * - The draft of a new model has the same routes under
 *   `/semantic-models/drafts/:id/context/files`, without `staged`.
 */
import type { JobProgressView } from '../types/jobProgress';
import { api, ApiError } from './api';
import { hasErrorCode, hasErrorStatus } from './errorCodes';
import { errorFromResponse, readJson, uploadWithSession } from './http';
import type { ContextFileFacts, ContextPartKind } from './semanticModelSuggestions';
import { announceWork } from './workStarted';

export interface ContextFileStatus extends ContextFileFacts {
  fileId: string;
  jobId: string | null;
  /** Not in the context yet. */
  staged: boolean;
  kind: ContextPartKind;
  /** While a PDF is read. */
  pagesRead: number | null;
  progress: JobProgressView | null;
}

export interface ContextFileStarted {
  fileId: string;
  jobId: string;
  progress: JobProgressView;
}

/**
 * Where the files of a context are kept. The editor knows no route: a model
 * and the draft of a new one (#1340) each give their own.
 */
export interface ContextFileOwner {
  /** A file is part of the context from its upload on, not from the next save: taking it off the list deletes it. */
  joinsAtOnce?: boolean;
  /** `onProgress`: how much of the file has been sent, 0 to 100. */
  upload: (file: File, onProgress: (percent: number) => void) => Promise<{ fileId: string }>;
  status: (fileId: string) => Promise<ContextFileStatus>;
  /** Takes back a file that was uploaded and not saved; with `joinsAtOnce`, any file. */
  remove: (fileId: string) => Promise<void>;
}

function uploadTo(base: string, query: string): ContextFileOwner['upload'] {
  return async (file, onProgress) => {
    const form = new FormData();
    form.append('file', file);
    const response = await uploadWithSession(api, `${base}${query}`, form, onProgress);
    if (!response.ok) throw await errorFromResponse(response);
    announceWork(base, response.status);
    return readJson<ContextFileStarted>(response);
  };
}

/** The files of a stored model, staged until its context is saved. */
export function modelContextFiles(modelId: string): ContextFileOwner {
  const base = `/semantic-models/${modelId}/context/files`;
  const status = (fileId: string) => api.get<ContextFileStatus>(`${base}/${fileId}`);
  return {
    upload: uploadTo(base, '?staged=true'),
    status,
    // A save whose answer was lost may have put the file into the context: then it is not taken back
    remove: async (fileId) => {
      if ((await status(fileId)).staged) await api.delete(`${base}/${fileId}`);
    },
  };
}

/** The files of the draft of a new model. Nothing is staged: an upload belongs to the draft at once. */
export function draftContextFiles(draftId: string): ContextFileOwner {
  const base = `/semantic-models/drafts/${encodeURIComponent(draftId)}/context/files`;
  return {
    joinsAtOnce: true,
    upload: uploadTo(base, ''),
    status: (fileId) => api.get<ContextFileStatus>(`${base}/${fileId}`),
    remove: async (fileId) => {
      await api.delete(`${base}/${fileId}`);
    },
  };
}

/** Words for a file that could not be uploaded. */
export function contextUploadErrorMessage(err: unknown): string {
  if (hasErrorStatus(err, 413)) return 'The file is larger than Knecta takes. Split it, or paste the part that matters into the notes.';
  if (hasErrorCode(err, 'UNSUPPORTED_TYPE')) return 'Knecta cannot read this type of file.';
  if (hasErrorCode(err, 'CONTEXT_FILE_LIMIT')) return 'The context has as many files as it can hold. Remove one, then try again.';
  return err instanceof Error ? err.message : 'The file could not be uploaded.';
}

/** Whether sending the same file again can end differently. */
export const canRetryUpload = (err: unknown): boolean => !(err instanceof ApiError) || !(err.status === 413 || err.status === 422);
