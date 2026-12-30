/**
 * A generation context while it is being written (#643): one main text and the
 * parts next to it (files, and texts another client added).
 *
 * It lives outside React state on purpose. The text has no length limit, so a
 * key stroke only replaces a string here: no component renders for it, and
 * whoever needs the text reads it when it needs it.
 */
import { useSyncExternalStore } from 'react';
import type { ContextFileFacts, ContextPartInput, ContextPartWrite, GenerationContext } from '../../../services/semanticModelSuggestions';
import type { SizedContext } from './useContextMeasure';

/** A part to start from: a stored one, or one of a retried run. */
export interface DraftSource extends ContextPartInput, Partial<ContextFileFacts> {
  addedBy?: { name: string | null } | null;
}

/** How far a file added here is on its way to the API (#1337; `contextUploads.ts`). */
export type FileUpload =
  | { phase: 'waiting'; source: File }
  | { phase: 'sending'; source: File; percent: number }
  /** `source` is null when the page was loaded again since the upload: then it cannot be sent again. */
  | { phase: 'failed'; source: File | null; error: string; canRetry: boolean }
  /** `queued`: other files are read first. */
  | { phase: 'reading'; source: File | null; queued: boolean; pagesRead: number | null }
  | { phase: 'done' };

/** A part next to the main text. */
export interface AddedPart extends ContextPartInput {
  key: string;
  words: number;
  /** Of a file the API read or reads; its text may not be known here. */
  facts: ContextFileFacts | null;
  /** Only of a file uploaded since the draft was made, or one that is still read. */
  upload: FileUpload | null;
  /** Added since the draft was made. */
  isNew: boolean;
  /** Who added it: a name, "you" for one added here, or null when it is not known. */
  addedBy: string | null;
}

export interface ContextDraft {
  id: number;
  /** The main text, as typed. */
  text: () => string;
  setText: (text: string) => void;
  added: () => readonly AddedPart[];
  /** Adds the text of a file; the name it got, or null when the same file is already there. */
  addFile: (name: string, text: string) => string | null;
  /** Adds a file that is uploaded; its key. */
  addUpload: (source: File) => string;
  /** What became known of an uploaded file; false when it was removed in the meantime. */
  updateUpload: (key: string, change: Partial<Pick<AddedPart, 'id' | 'kind' | 'facts' | 'upload'>>) => boolean;
  /** The text of another typed part. Like `setText` it renders nothing. */
  setPartText: (key: string, text: string) => void;
  remove: (key: string) => void;
  /** Every part whose text is known here and holds something, in order: what a run or a request is sent. */
  parts: () => ContextPartInput[];
  /** What saves the context: a stored or uploaded file goes by its id, never with its text. */
  writes: () => ContextPartWrite[];
  /** What makes a draft like this one again. */
  sources: () => DraftSource[];
  /** What the size is made of: the parts to send, and the characters of files whose length the API told. */
  measurable: () => { parts: ContextPartInput[]; readCharacters: number };
  /** Raised by every change of what is saved, not by the progress of a file; two equal versions hold the same text. */
  version: () => number;
  subscribe: (listener: () => void) => () => void;
  /** The last size asked for, so that going back and forth asks once. */
  measured?: { key: string; measure: SizedContext };
  /** After a 429: no size is asked for by itself before this time (ms). */
  quietUntil?: number;
}

const isBlank = (text: string) => !/\S/.test(text);

/** Counts without building a list: a file can hold a million words. */
export function countWords(text: string): number {
  const word = /\S+/g;
  let count = 0;
  while (word.test(text)) count += 1;
  return count;
}

function splitName(name: string): [stem: string, extension: string] {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/** Whether `title` is `name`, or `name` with a number as `freeName` gives it. */
function isNameOrNumbered(title: string, name: string): boolean {
  if (title === name) return true;
  const [stem, extension] = splitName(name);
  const [before, after] = [`${stem} (`, `)${extension}`];
  return title.startsWith(before) && title.endsWith(after) && /^\d+$/.test(title.slice(before.length, -after.length));
}

/** `glossary.md`, then `glossary (2).md`. */
function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const [stem, extension] = splitName(name);
  let i = 2;
  while (taken.has(`${stem} (${i})${extension}`)) i += 1;
  return `${stem} (${i})${extension}`;
}

/** Null for a typed text and for a file from before the API read files. */
function factsOf(source: Partial<ContextFileFacts>): ContextFileFacts | null {
  if (!source.readStatus && !source.fileName) return null;
  const { fileName = null, mime = null, bytes = null, pages = null, pagesWithoutText = null, chars = null, words = null, readStatus = null, readCode = null } = source;
  return { fileName, mime, bytes, pages, pagesWithoutText, chars, words, readStatus, readCode };
}

let nextId = 1;

/** `joinsAtOnce`: the files belong to an owner that keeps them from their upload on (`ContextFileOwner`). */
export function createContextDraft(source: readonly DraftSource[] = [], { joinsAtOnce = false }: { joinsAtOnce?: boolean } = {}): ContextDraft {
  const listeners = new Set<() => void>();
  let version = 0;
  let nextKey = 1;
  const changed = () => {
    version += 1;
    listeners.forEach((listener) => listener());
  };

  // The first untitled text is the main one and keeps its place; without one, the main text comes first
  const found = source.findIndex((p) => p.kind === 'text' && !p.title);
  const mainId = found < 0 ? undefined : source[found].id;
  let mainAt = Math.max(found, 0);
  let text = found < 0 ? '' : source[found].text;
  let added: readonly AddedPart[] = source
    .filter((_p, i) => i !== found)
    .map(({ id, kind, title, text: t, addedBy, ...rest }) => {
      const facts = factsOf(rest);
      const isRead = joinsAtOnce && kind !== 'text' && id && facts && !facts.readStatus;
      return {
        ...(id ? { id } : {}),
        kind,
        title,
        text: t,
        key: `p${nextKey++}`,
        words: countWords(t),
        addedBy: addedBy?.name ?? null,
        facts,
        upload: isRead ? { phase: 'reading', source: null, queued: false, pagesRead: null } : null,
        isNew: false,
      };
    });
  const main = (): ContextPartInput => ({ ...(mainId ? { id: mainId } : {}), kind: 'text', title: '', text });
  /** The main text among the others, where it was. */
  const inOrder = <T,>(others: readonly T[], own: T): T[] => [...others.slice(0, mainAt), own, ...others.slice(mainAt)];
  const content = ({ id, kind, title, text: t }: AddedPart): ContextPartInput => ({ ...(id ? { id } : {}), kind, title, text: t });

  return {
    id: nextId++,
    text: () => text,
    setText: (next) => {
      if (next === text) return;
      text = next;
      changed();
    },
    added: () => added,
    addFile: (name, fileText) => {
      if (added.some((p) => p.kind === 'file' && isNameOrNumbered(p.title, name) && p.text === fileText)) return null;
      const title = freeName(name, new Set(added.map((p) => p.title)));
      added = [...added, { kind: 'file', title, text: fileText, key: `p${nextKey++}`, words: countWords(fileText), addedBy: 'you', facts: null, upload: null, isNew: true }];
      changed();
      return title;
    },
    addUpload: (file) => {
      const key = `p${nextKey++}`;
      const facts: ContextFileFacts = { fileName: file.name, mime: null, bytes: file.size, pages: null, pagesWithoutText: null, chars: null, words: null, readStatus: null, readCode: null };
      added = [...added, { kind: 'file', title: file.name, text: '', key, words: 0, addedBy: 'you', facts, upload: { phase: 'waiting', source: file }, isNew: true }];
      changed();
      return key;
    },
    updateUpload: (key, change) => {
      const before = added.find((p) => p.key === key);
      if (!before) return false;
      added = added.map((p) => (p === before ? { ...p, ...change } : p));
      // Its text counts from here on; anything else is progress
      if (change.facts && change.facts.chars !== before.facts?.chars) changed();
      else listeners.forEach((listener) => listener());
      return true;
    },
    setPartText: (key, next) => {
      const part = added.find((p) => p.key === key);
      if (!part || part.text === next) return;
      // In place, so that the list stays the same one and nothing renders
      part.text = next;
      changed();
    },
    remove: (key) => {
      const at = added.findIndex((p) => p.key === key);
      if (at < 0) return;
      if (at < mainAt) mainAt -= 1;
      added = added.filter((p) => p.key !== key);
      changed();
    },
    parts: () => inOrder(added.map(content), main()).filter((p) => !isBlank(p.text)),
    writes: () =>
      inOrder<ContextPartWrite | null>(
        added.map((part) => {
          if (part.upload) return (joinsAtOnce || part.upload.phase === 'done') && part.id ? { id: part.id } : null;
          if (part.kind !== 'text' && part.id) return { id: part.id };
          return isBlank(part.text) ? null : content(part);
        }),
        isBlank(text) ? null : main(),
      ).filter((p): p is ContextPartWrite => p !== null),
    sources: () => inOrder<DraftSource>(added.map((part) => ({ ...content(part), ...part.facts, addedBy: { name: part.addedBy } })), main()),
    measurable: () => {
      const known = (p: AddedPart) => p.facts?.chars ?? null;
      const unknown = added.filter((p) => known(p) === null && !p.upload && !isBlank(p.text)).map(content);
      return {
        parts: isBlank(text) ? unknown : [main(), ...unknown],
        readCharacters: added.reduce((sum, p) => sum + (known(p) ?? 0), 0),
      };
    },
    version: () => version,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** A draft of one text, such as the context of a run from before the parts. */
export const draftOfText = (text: string | null | undefined): ContextDraft => createContextDraft(text ? [{ kind: 'text', title: '', text }] : []);

/** The draft that edits a stored context. */
export const draftOfContext = ({ parts, context }: Pick<GenerationContext, 'parts' | 'context'>): ContextDraft => (parts?.length ? createContextDraft(parts) : draftOfText(context));

/** The parts next to the main text; typing does not render the component. */
export const useAddedParts = (draft: ContextDraft): readonly AddedPart[] => useSyncExternalStore(draft.subscribe, draft.added);

export const isUnderWay = ({ upload }: AddedPart) => upload !== null && upload.phase !== 'done' && upload.phase !== 'failed';

/** On its way to the API, or waiting for its turn. */
export const isSending = ({ upload }: AddedPart) => upload?.phase === 'waiting' || upload?.phase === 'sending';

export const useFilesSending = (draft: ContextDraft): number => useSyncExternalStore(draft.subscribe, () => draft.added().filter(isSending).length);

/** How many files are still uploaded or read: the context cannot be saved with them yet. */
export const useFilesUnderWay = (draft: ContextDraft): number => useSyncExternalStore(draft.subscribe, () => draft.added().filter(isUnderWay).length);

/** Whether anything changed since the draft was made; renders once, at the first change. */
export const useDraftTouched = (draft: ContextDraft): boolean => useSyncExternalStore(draft.subscribe, () => draft.version() > 0);

/** The text an AI step reads: the same rule as `joinContextParts` of the API. */
export function joinParts(parts: readonly ContextPartInput[]): string {
  return parts
    .filter((p) => !isBlank(p.text))
    .map((p) => (p.kind !== 'text' ? `### File: ${p.title.replace(/\s+/g, ' ').trim()}\n${p.text}` : p.text))
    .join('\n\n');
}
