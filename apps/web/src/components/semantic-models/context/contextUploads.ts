/**
 * Sends the files of a context draft to the API and follows their reading
 * (#1337). It works on the draft, not on a component: an upload goes on when
 * the editor is not on the screen, and whoever shows the draft sees it.
 */
import { isTooManyRequests, hasErrorStatus } from '../../../services/errorCodes';
import { canRetryUpload, contextUploadErrorMessage, type ContextFileOwner, type ContextFileStatus } from '../../../services/semanticModelContextFiles';
import { retryAfterSeconds } from '../../../services/semanticModelSuggestions';
import { isJobLive } from '../../../types/jobProgress';
import type { AddedPart, ContextDraft } from './contextDraft';

/** Files sent at the same time. */
const PARALLEL_UPLOADS = 3;
/** Files asked about at the same time. The API reads one file of a person after the other, first come first. */
const FOLLOWED_AT_ONCE = 6;
/** How often the reading is asked about. A text file is read in a moment, so this is quicker than most polls. */
export const FOLLOW_MS = 1500;
/** After a 429 that does not say how long. */
const DEFAULT_RETRY_SECONDS = 30;

interface Sending {
  active: number;
  /** After a 429: nothing is sent before it fires. */
  pause?: ReturnType<typeof setTimeout>;
}
const sendings = new WeakMap<ContextDraft, Sending>();

function sendingOf(draft: ContextDraft): Sending {
  const known = sendings.get(draft);
  if (known) return known;
  const made: Sending = { active: 0 };
  sendings.set(draft, made);
  return made;
}

/** A file nobody saved; one that cannot be taken back now is deleted by the API after a day. */
const takeBack = (owner: ContextFileOwner, fileId: string) => void owner.remove(fileId).catch(() => undefined);

async function send(draft: ContextDraft, owner: ContextFileOwner, key: string, source: File): Promise<void> {
  const sending = sendingOf(draft);
  sending.active += 1;
  draft.updateUpload(key, { upload: { phase: 'sending', source, percent: 0 } });
  let shown = 0;
  try {
    const { fileId } = await owner.upload(source, (percent) => {
      if (percent === shown) return;
      shown = percent;
      draft.updateUpload(key, { upload: { phase: 'sending', source, percent } });
    });
    if (!draft.updateUpload(key, { id: fileId, upload: { phase: 'reading', source, queued: false, pagesRead: null } })) takeBack(owner, fileId);
  } catch (err) {
    if (isTooManyRequests(err)) {
      draft.updateUpload(key, { upload: { phase: 'waiting', source } });
      sending.pause ??= setTimeout(() => {
        sending.pause = undefined;
        sendWaiting(draft, owner);
      }, (retryAfterSeconds(err) ?? DEFAULT_RETRY_SECONDS) * 1000);
    } else draft.updateUpload(key, { upload: { phase: 'failed', source, error: contextUploadErrorMessage(err), canRetry: canRetryUpload(err) } });
  } finally {
    sending.active -= 1;
    sendWaiting(draft, owner);
  }
}

/** Sends the files that wait, a few at a time, in the order they were added. */
function sendWaiting(draft: ContextDraft, owner: ContextFileOwner): void {
  const sending = sendingOf(draft);
  while (!sending.pause && sending.active < PARALLEL_UPLOADS) {
    const next = draft.added().find((p) => p.upload?.phase === 'waiting');
    if (next?.upload?.phase !== 'waiting') return;
    void send(draft, owner, next.key, next.upload.source);
  }
}

export function uploadFiles(draft: ContextDraft, owner: ContextFileOwner, files: readonly File[]): void {
  files.forEach((file) => draft.addUpload(file));
  sendWaiting(draft, owner);
}

/** Sends a file again that did not arrive. */
export function retryUpload(draft: ContextDraft, owner: ContextFileOwner, { key, upload }: AddedPart): void {
  if (upload?.phase !== 'failed' || !upload.source) return;
  draft.updateUpload(key, { id: undefined, upload: { phase: 'waiting', source: upload.source } });
  sendWaiting(draft, owner);
}

/** Takes a part off the list. A file the owner holds beside the saved context is removed there at once; any other leaves with the save. */
export function removePart(draft: ContextDraft, owner: ContextFileOwner | undefined, { key, id, kind, upload }: AddedPart): void {
  draft.remove(key);
  if (owner && id && (upload || (owner.joinsAtOnce && kind !== 'text'))) takeBack(owner, id);
}

/** The draft is given up: takes back every file uploaded for it. */
export function discardUploads(draft: ContextDraft, owner: ContextFileOwner): void {
  draft.added().filter((p) => p.upload).forEach((part) => removePart(draft, owner, part));
}

const isWaiting = ({ progress }: ContextFileStatus) =>
  progress !== null && isJobLive(progress) && (progress.status === 'queued' || (progress.steps.length > 0 && progress.steps.every((s) => s.state === 'waiting')));

function apply(draft: ContextDraft, key: string, source: File | null, status: ContextFileStatus): void {
  const { fileName, mime, bytes, pages, pagesWithoutText, chars, words = null, readStatus, readCode } = status;
  draft.updateUpload(key, {
    kind: status.kind,
    facts: { fileName: fileName ?? source?.name ?? null, mime, bytes: bytes ?? source?.size ?? null, pages, pagesWithoutText, chars, words, readStatus, readCode },
    upload: readStatus ? { phase: 'done' } : { phase: 'reading', source, queued: isWaiting(status), pagesRead: status.pagesRead },
  });
}

export const isBeingRead = ({ upload }: AddedPart) => upload?.phase === 'reading';

/** One poll: asks about the files that are read. Rejects when one could not be asked. */
export async function followReading(draft: ContextDraft, owner: ContextFileOwner): Promise<void> {
  const failures = await Promise.all(
    draft.added().filter(isBeingRead).slice(0, FOLLOWED_AT_ONCE).map(async ({ key, id, upload }) => {
      if (upload?.phase !== 'reading' || !id) return null;
      const { source } = upload;
      try {
        apply(draft, key, source, await owner.status(id));
        return null;
      } catch (err) {
        if (!hasErrorStatus(err, 404)) return { err };
        draft.updateUpload(key, { id: undefined, upload: { phase: 'failed', source, error: 'Knecta no longer has the file.', canRetry: source !== null } });
        return null;
      }
    }),
  );
  const failure = failures.find((f) => f !== null);
  if (failure) throw failure.err;
}
