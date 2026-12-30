/**
 * A draft of "New semantic model" while it is open (#1340): what is on the
 * screen, and what the server has of it.
 *
 * It lives outside React, one per draft, so that an upload or a save under way
 * ends also when the person goes to another page (New connection), and the
 * wizard finds the same draft on the way back. Once nothing is under way and no
 * screen shows it, it is forgotten: the server has it. `AuthContext` forgets
 * everything when the person signs out. Never write any of it to
 * `localStorage` or `sessionStorage`.
 */
import { useSyncExternalStore } from 'react';
import { CONTEXT_FILE_NOT_FOUND, CONTEXT_FILE_READING, DRAFT_NOT_FOUND, hasErrorCode } from '../../../services/errorCodes';
import { draftContextFiles, type ContextFileOwner } from '../../../services/semanticModelContextFiles';
import {
  createModelDraft,
  getDraftContext,
  getModelDraft,
  saveDraftContext,
  updateModelDraft,
  type DraftContext,
  type ModelDraft,
  type ModelDraftFields,
  type WizardStepKey,
} from '../../../services/semanticModelDrafts';
import { contextErrorMessage, type ContextLimits } from '../../../services/semanticModelSuggestions';
import { createContextDraft, isSending, type ContextDraft } from '../context/contextDraft';
import { tableKey, type SelectedTable } from './useTableSelection';

/** Typing rests this long before it is saved. */
export const SAVE_DELAY_MS = 800;
/** A context is saved again this long after it was refused because a file was read. */
const READING_RETRY_MS = 3000;

export interface DraftFields {
  name: string;
  description: string;
  step: WizardStepKey;
  connectionIds: readonly string[];
  selection: readonly SelectedTable[];
  /** Per chosen connection, whether the run reads its query history (#1349). */
  queryHistory: Readonly<Record<string, boolean>>;
}

export type SaveState =
  | { status: 'saved' }
  | { status: 'saving' }
  /** What is on the screen is not on the server. */
  | { status: 'failed'; message: string }
  /** The server no longer has the draft. */
  | { status: 'gone' };

export interface DraftSession {
  readonly id: string;
  readonly context: ContextDraft;
  readonly files: ContextFileOwner;
  readonly limits: ContextLimits | undefined;
  fields: () => DraftFields;
  /** Takes over what is on the screen; what differs is saved in a moment. */
  update: (fields: DraftFields) => void;
  /** Saves now. True when the server then has everything. */
  flush: () => Promise<boolean>;
  saveState: () => SaveState;
  /**
   * Chosen connections the person cannot use any more; the draft on the server
   * still has them with their tables. While there are any, no other choice of
   * connections, tables or query history is saved: that would take them out.
   */
  unavailable: () => number;
  /** Goes on without them: the next save takes them out of the draft. */
  leaveOutUnavailable: () => void;
  subscribe: (listener: () => void) => () => void;
  /** A screen shows it; the function it returns says that the screen is gone. */
  hold: () => () => void;
  /** Its run started or the person signed out: nothing is saved any more. */
  close: () => void;
}

const SAVED: SaveState = { status: 'saved' };
const SAVING: SaveState = { status: 'saving' };
const GONE: SaveState = { status: 'gone' };

const sessions = new Map<string, DraftSession>();
/** Raised by sign-out: a draft that was still on its way then is not kept. */
let signedInRound = 0;

const same = (a: readonly unknown[], b: readonly unknown[]) => a === b || (a.length === b.length && a.every((v, i) => v === b[i]));

/** Column counts that a listing gave since are no change. */
const sameTables = (a: readonly SelectedTable[], b: readonly SelectedTable[]) =>
  a === b || (a.length === b.length && a.every((t, i) => t === b[i] || (tableKey(t) === tableKey(b[i]) && t.via === b[i].via && t.q === b[i].q)));

const sameChoices = (a: Readonly<Record<string, boolean>>, b: Readonly<Record<string, boolean>>) => a === b || (Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((id) => a[id] === b[id]));

/** The typed texts of a context: the main one, then each other with its key. A file is not saved with them. */
const typedTexts = (context: ContextDraft): readonly string[] => [context.text(), ...context.added().flatMap((p) => (p.kind === 'text' ? [p.key, p.text] : []))];

function openSession(draft: ModelDraft, stored: DraftContext): DraftSession {
  const { id } = draft;
  const known = sessions.get(id);
  if (known) return known;

  // Everything in it is the person's own: a row does not say who added it
  const context = createContextDraft(stored.parts.map((part) => ({ ...part, addedBy: null })), { joinsAtOnce: true });
  const listeners = new Set<() => void>();
  let fields: DraftFields = { name: draft.name, description: draft.description, step: draft.step, connectionIds: draft.connectionIds, selection: draft.selection, queryHistory: draft.queryHistory ?? {} };
  const unsaved = new Set<keyof DraftFields>();
  let unavailable = draft.unavailableConnections ?? 0;
  let savedTexts = typedTexts(context);
  /** A file was taken off the list and could not be deleted: the next save of the context leaves it out. */
  let fileLeft = false;
  let state: SaveState = SAVED;
  let closed = false;
  let shown = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | null = null;
  let contextSave: Promise<unknown> = Promise.resolve();

  const tell = (next: SaveState) => {
    if (next.status === state.status && next.status !== 'failed') return;
    state = next;
    listeners.forEach((listener) => listener());
  };
  const contextUnsaved = () => fileLeft || !same(typedTexts(context), savedTexts);
  const isClean = () => unsaved.size === 0 && !contextUnsaved();
  const forgetWhenIdle = () => {
    // A file that was not uploaded is only here
    if (shown === 0 && isClean() && !running && !context.added().some(({ upload }) => upload && !['reading', 'done'].includes(upload.phase))) sessions.delete(id);
  };

  const saveFields = async () => {
    if (unsaved.size === 0) return;
    const names = [...unsaved];
    unsaved.clear();
    const has = (...wanted: (keyof DraftFields)[]) => wanted.some((name) => names.includes(name));
    const name = fields.name.trim();
    const body: Partial<ModelDraftFields> = {
      // An emptied name is not a change yet: the step cannot be left without one
      ...(has('name') && name ? { name } : {}),
      ...(has('description') ? { description: fields.description.trim() } : {}),
      ...(has('step') ? { step: fields.step } : {}),
      ...(has('queryHistory') ? { queryHistory: { ...fields.queryHistory } } : {}),
      // Together: the API refuses a table, or a choice, of a connection that is not in the list
      ...(has('connectionIds', 'selection', 'queryHistory')
        ? { connectionIds: [...fields.connectionIds], selection: fields.selection.map(({ columnCount: _, ...table }) => table) }
        : {}),
    };
    if (Object.keys(body).length === 0) return;
    try {
      await updateModelDraft(id, body);
    } catch (err) {
      names.forEach((n) => unsaved.add(n));
      throw err;
    }
  };
  /** True when it has to wait for a file. */
  const saveContext = async (): Promise<boolean> => {
    if (!contextUnsaved()) return false;
    // Saving the list now would leave out a file on its way
    if (context.added().some(isSending)) return true;
    const texts = typedTexts(context);
    const leaving = fileLeft;
    fileLeft = false;
    try {
      const request = saveDraftContext(id, context.writes());
      contextSave = request.catch(() => undefined);
      await request;
      savedTexts = texts;
      return false;
    } catch (err) {
      fileLeft ||= leaving;
      if (hasErrorCode(err, CONTEXT_FILE_READING)) return true;
      if (hasErrorCode(err, CONTEXT_FILE_NOT_FOUND) && (await markLostFiles())) return false;
      throw err;
    }
  };
  /** Files that were removed elsewhere, in another tab, no longer stop a save. False when there is none. */
  const markLostFiles = async (): Promise<boolean> => {
    const there = new Set((await getDraftContext(id)).parts.map((p) => p.id));
    const lost = context.added().filter((p) => p.kind !== 'text' && p.id && !there.has(p.id));
    lost.forEach(({ key }) => context.updateUpload(key, { id: undefined, upload: { phase: 'failed', source: null, error: 'Knecta no longer has the file.', canRetry: false } }));
    return lost.length > 0;
  };

  const save = async () => {
    try {
      let waits = false;
      while (!closed && !waits && !isClean()) {
        await saveFields();
        if (!closed) waits = await saveContext();
      }
      if (closed) return;
      if (isClean()) tell(SAVED);
      else schedule(READING_RETRY_MS);
    } catch (err) {
      if (closed) return;
      if (hasErrorCode(err, DRAFT_NOT_FOUND)) {
        session.close();
        tell(GONE);
      } else tell({ status: 'failed', message: contextErrorMessage(err) });
    }
  };
  const run = (): Promise<void> => {
    clearTimeout(timer);
    if (!isClean()) tell(SAVING);
    running ??= save().finally(() => {
      running = null;
      forgetWhenIdle();
    });
    return running;
  };
  const schedule = (delay = SAVE_DELAY_MS) => {
    if (closed) return;
    tell(SAVING);
    clearTimeout(timer);
    timer = setTimeout(() => void run(), delay);
  };

  const files = draftContextFiles(id);
  const session: DraftSession = {
    id,
    context,
    limits: stored.limits,
    files: {
      ...files,
      // A list that is being saved does not name this file yet, and would remove it
      upload: async (file, onProgress) => {
        await contextSave;
        return files.upload(file, onProgress);
      },
      remove: async (fileId) => {
        try {
          await files.remove(fileId);
        } catch (err) {
          if ((err as { status?: unknown }).status === 404) return;
          fileLeft = true;
          schedule();
        }
      },
    },
    fields: () => fields,
    update: (next) => {
      if (closed) return;
      const before = fields;
      fields = next;
      for (const name of ['name', 'description', 'step'] as const) if (next[name] !== before[name]) unsaved.add(name);
      if (unavailable === 0) {
        if (!same(next.connectionIds, before.connectionIds)) unsaved.add('connectionIds');
        if (!sameTables(next.selection, before.selection)) unsaved.add('selection');
        // Saved together with the connections, so it waits with them
        if (!sameChoices(next.queryHistory, before.queryHistory)) unsaved.add('queryHistory');
      }
      if (unsaved.size > 0) schedule();
    },
    flush: async () => {
      // A save on its way may have begun before the last change
      while (!closed && !isClean()) {
        const before = running;
        await run();
        if (!before && !isClean()) return false;
      }
      return !closed;
    },
    saveState: () => state,
    unavailable: () => unavailable,
    leaveOutUnavailable: () => {
      if (closed || unavailable === 0) return;
      unavailable = 0;
      unsaved.add('connectionIds').add('selection').add('queryHistory');
      schedule();
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hold: () => {
      shown += 1;
      return () => {
        shown -= 1;
        // After a remount of the same screen had its chance to hold it again
        void Promise.resolve().then(() => (isClean() ? forgetWhenIdle() : void run()));
      };
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
      stopListening();
      sessions.delete(id);
      // What waits to be sent is not sent any more
      context.added().filter(({ upload }) => upload?.phase === 'waiting').forEach(({ key }) => context.remove(key));
    },
  };
  // Also told of the progress of a file: a save may have waited for it
  const stopListening = context.subscribe(() => {
    if (contextUnsaved()) schedule();
    else if (shown === 0) forgetWhenIdle();
  });
  sessions.set(id, session);
  return session;
}

/** The session of a draft that is open in this browser tab, if there is one. */
export const openedDraft = (id: string): DraftSession | undefined => sessions.get(id);

/** Opens a draft of the server; the one that is already open when there is one. */
export async function openDraft(id: string): Promise<DraftSession> {
  const known = sessions.get(id);
  if (known) return known;
  const mine = signedInRound;
  const [draft, context] = await Promise.all([getModelDraft(id), getDraftContext(id)]);
  const session = openSession(draft, context);
  if (mine !== signedInRound) session.close();
  return session;
}

/** Makes a draft on the server and opens it. */
export async function startDraft(body: Partial<ModelDraftFields> & { fromRunId?: string }): Promise<DraftSession> {
  const mine = signedInRound;
  const draft = await createModelDraft(body);
  const session = openSession(draft, await getDraftContext(draft.id));
  if (mine !== signedInRound) session.close();
  return session;
}

/** Signed out, session ended, or somebody else signed in: nothing of a draft stays in memory. */
export function forgetDrafts(): void {
  signedInRound += 1;
  [...sessions.values()].forEach((session) => session.close());
}

/** How many chosen connections the person cannot use any more. */
export const useUnavailable = (session: DraftSession | null): number => useSyncExternalStore(session?.subscribe ?? noChange, session?.unavailable ?? none);
const none = () => 0;

export const useSaveState = (session: DraftSession | null): SaveState => useSyncExternalStore(session?.subscribe ?? noChange, session?.saveState ?? savedNothing);
const noChange = () => () => undefined;
const savedNothing = () => SAVED;
