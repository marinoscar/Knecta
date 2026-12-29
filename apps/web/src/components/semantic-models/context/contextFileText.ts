/** Every word about a file of a generation context (#1337): its size, its state and why it could not be read. */
import { formatBytes } from '../../../utils/formatBytes';
import type { ContextReadCode } from '../../../services/semanticModelSuggestions';
import type { AddedPart } from './contextDraft';

const n = (v: number) => v.toLocaleString('en-US');
const count = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;

/** What the API reads. Checked here only to say so before an upload; the API decides from the content. */
export const UPLOAD_EXTENSIONS = ['.pdf', '.md', '.txt', '.csv', '.yaml', '.yml', '.json', '.sql'];
const MB = 1024 * 1024;
const MAX_PDF_MB = 50;
const MAX_TEXT_MB = 20;

export const UPLOAD_HINT = `PDF up to ${MAX_PDF_MB} MB. Markdown, text, CSV, YAML, JSON or SQL up to ${MAX_TEXT_MB} MB.`;
export const BROWSER_HINT = `Markdown, text, CSV, YAML or JSON, up to ${MAX_TEXT_MB} MB each.`;

/** Why a file is not worth uploading, or null. */
export function uploadRefusal({ name, size }: File): string | null {
  const lower = name.toLowerCase();
  if (!UPLOAD_EXTENSIONS.some((e) => lower.endsWith(e))) return `${name} was not added: Knecta reads ${UPLOAD_EXTENSIONS.join(', ')}.`;
  if (size === 0) return `${name} was not added: it is empty.`;
  const max = lower.endsWith('.pdf') ? MAX_PDF_MB : MAX_TEXT_MB;
  return size > max * MB ? `${name} was not added: it is larger than ${max} MB.` : null;
}

/** One sentence per reason: what is wrong, then what to do. */
const UNREADABLE: Record<ContextReadCode, string> = {
  NO_TEXT: 'It holds pictures of pages, not text. Add a version with selectable text, or continue without it.',
  ENCRYPTED: 'It is protected with a password. Add a copy without protection, or continue without it.',
  TOO_LARGE: 'It is larger than Knecta reads. Split it, then add the part that matters.',
  TOO_MANY_PAGES: 'It has more pages than Knecta reads. Split it, then add the part that matters.',
  READ_TOO_SLOW: 'Reading it took too long, so Knecta stopped. Split it, or add it as text.',
  READER_STOPPED: 'The reading stopped before it ended. Remove the file and add it again.',
  UNSUPPORTED_TYPE: 'Its content is not of a type Knecta reads. Add it as PDF or text.',
  NOT_TEXT: 'It is not text in UTF-8. Save it as UTF-8 text, then add it again.',
};

export const partName = (part: Pick<AddedPart, 'title' | 'facts' | 'kind'>): string => part.facts?.fileName || part.title || (part.kind === 'text' ? 'Another text' : 'File without a name');

/** "214 pages" of a PDF, "18,400 words" of a text file, or its size when nobody counted them. */
export function fileSize({ facts, words }: AddedPart): string {
  if (facts?.pages) return count(facts.pages, 'page', 'pages');
  if (facts?.words != null) return count(facts.words, 'word', 'words');
  if (facts?.bytes != null) return formatBytes(facts.bytes);
  return count(words, 'word', 'words');
}

export type FileState =
  /** Words alone: something goes on. */
  | { live: true; text: string }
  | { live: false; status: 'completed' | 'partial' | 'failed'; text: string; reason: string | null };

export function fileState({ facts, upload }: AddedPart): FileState {
  if (upload?.phase === 'waiting') return { live: true, text: 'Waiting to upload' };
  if (upload?.phase === 'sending') return { live: true, text: upload.percent > 0 && upload.percent < 100 ? `Uploading ${upload.percent}%` : 'Uploading' };
  if (upload?.phase === 'failed') return { live: false, status: 'failed', text: 'Not uploaded', reason: `${upload.error.replace(/([^.!?])$/, '$1.')} It is not part of the context.` };
  if (upload?.phase === 'reading') {
    if (upload.queued) return { live: true, text: 'Waiting to be read' };
    const pages = facts?.pages;
    return { live: true, text: pages && upload.pagesRead !== null ? `Reading page ${n(Math.min(pages, Math.max(1, upload.pagesRead)))} of ${n(pages)}` : 'Reading' };
  }
  if (facts?.readStatus === 'unreadable') {
    const known = Object.prototype.hasOwnProperty.call(UNREADABLE, facts.readCode ?? '');
    return { live: false, status: 'failed', text: 'Cannot be read', reason: known ? UNREADABLE[facts.readCode as ContextReadCode] : 'Knecta could not read it. Add it in another form, or continue without it.' };
  }
  if (facts?.readStatus === 'partial') {
    const without = facts.pagesWithoutText;
    const which = without && facts.pages ? `${n(without)} of ${n(facts.pages)} pages ${without === 1 ? 'holds' : 'hold'} no text and ${without === 1 ? 'is' : 'are'}` : 'A part of it holds no text and is';
    return { live: false, status: 'partial', text: 'Read in part', reason: `${which} not used.` };
  }
  return { live: false, status: 'completed', text: 'Read', reason: null };
}
