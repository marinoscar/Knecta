/**
 * A generation context while it is being written (#643): one main text and the
 * parts next to it (files, and texts another client added).
 *
 * It lives outside React state on purpose. The text has no length limit, so a
 * key stroke only replaces a string here: no component renders for it, and
 * whoever needs the text reads it when it needs it.
 */
import { useSyncExternalStore } from 'react';
import type { ContextMeasure, ContextPartInput } from '../../../services/semanticModelSuggestions';

/** A part to start from: a stored one, or one of a retried run. */
export interface DraftSource extends ContextPartInput {
  addedBy?: { name: string | null } | null;
}

/** A part next to the main text. */
export interface AddedPart extends ContextPartInput {
  key: string;
  words: number;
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
  remove: (key: string) => void;
  /** What is saved or sent: every part that holds something, in order. */
  parts: () => ContextPartInput[];
  /** Raised by every change; two equal versions hold the same text. */
  version: () => number;
  subscribe: (listener: () => void) => () => void;
  /** The last size asked for, so that going back and forth asks once. */
  measured?: { key: string; measure: ContextMeasure };
}

const isBlank = (text: string) => !/\S/.test(text);

/** Counts without building a list: a file can hold a million words. */
export function countWords(text: string): number {
  const word = /\S+/g;
  let count = 0;
  while (word.test(text)) count += 1;
  return count;
}

/** `glossary.md`, then `glossary (2).md`. */
function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let i = 2;
  while (taken.has(`${stem} (${i})${extension}`)) i += 1;
  return `${stem} (${i})${extension}`;
}

let nextId = 1;

export function createContextDraft(source: readonly DraftSource[] = []): ContextDraft {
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
    .map(({ id, kind, title, text: t, addedBy }) => ({ ...(id ? { id } : {}), kind, title, text: t, key: `p${nextKey++}`, words: countWords(t), addedBy: addedBy?.name ?? null }));

  return {
    id: nextId++,
    text: () => text,
    setText: (next) => {
      if (next === text) return;
      text = next;
      changed();
    },
    added: () => added,
    addFile: (name, content) => {
      const sameName = added.filter((p) => p.kind === 'file' && p.title === name);
      if (sameName.some((p) => p.text === content)) return null;
      const title = freeName(name, new Set(added.map((p) => p.title)));
      added = [...added, { kind: 'file', title, text: content, key: `p${nextKey++}`, words: countWords(content), addedBy: 'you' }];
      changed();
      return title;
    },
    remove: (key) => {
      const at = added.findIndex((p) => p.key === key);
      if (at < 0) return;
      if (at < mainAt) mainAt -= 1;
      added = added.filter((p) => p.key !== key);
      changed();
    },
    parts: () => {
      const others = added.map(({ id, kind, title, text: t }) => ({ ...(id ? { id } : {}), kind, title, text: t }));
      const main: ContextPartInput[] = isBlank(text) ? [] : [{ ...(mainId ? { id: mainId } : {}), kind: 'text', title: '', text }];
      return [...others.slice(0, mainAt), ...main, ...others.slice(mainAt)];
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

/** The parts next to the main text; typing does not render the component. */
export const useAddedParts = (draft: ContextDraft): readonly AddedPart[] => useSyncExternalStore(draft.subscribe, draft.added);

/** Whether anything changed since the draft was made; renders once, at the first change. */
export const useDraftTouched = (draft: ContextDraft): boolean => useSyncExternalStore(draft.subscribe, () => draft.version() > 0);

/** The text an AI step reads: the same rule as `joinContextParts` of the API. */
export function joinParts(parts: readonly ContextPartInput[]): string {
  return parts
    .filter((p) => !isBlank(p.text))
    .map((p) => (p.kind === 'file' ? `### File: ${p.title.replace(/\s+/g, ' ').trim()}\n${p.text}` : p.text))
    .join('\n\n');
}
