/**
 * The draft of "New semantic model" while the person is on another page (#895):
 * the New connection page, then back.
 *
 * It is in memory only, above the routes. Never write it to `localStorage` or
 * `sessionStorage`: the generation context is not stored outside the model, and
 * can be megabytes. A full page reload loses it. `AuthContext` clears it when
 * the person signs out.
 */
import type { TableReference } from '../../../types';
import type { ConnectionTestOutcome } from '../../connections/ConnectionForm';
import type { ContextDraft } from '../context/contextDraft';
import type { SelectedTable } from './useTableSelection';

/** Where the person is inside the first step. */
export type TablePlace =
  | { screen: 'sources' }
  | { screen: 'databases'; connectionId: string }
  | { screen: 'tables'; connectionId: string; database: string };

export interface WizardDraft {
  /** The chosen tables by `tableKey`, as `useTableSelection` holds them. */
  selection: ReadonlyMap<string, SelectedTable>;
  place: TablePlace;
  /** Index of the step: 0 tables, 1 name and context, 2 generate. */
  step: number;
  name: string;
  description: string;
  /** The object itself, not a copy: its text lives outside React and keeps changing in place. */
  context: ContextDraft;
}

let draft: WizardDraft | null = null;

/** The draft, or null when there is none. */
export const readWizardDraft = (): WizardDraft | null => draft;

/** Replaces the whole draft. */
export const writeWizardDraft = (next: WizardDraft): void => {
  draft = next;
};

/** Forgets the draft: a run started, Cancel, or sign-out. */
export const clearWizardDraft = (): void => {
  draft = null;
};

/** Tables and sources of a selection. A source is a connection with a database, as in `sourcesOfSelection` of the API. */
export function countSelection(tables: Iterable<TableReference>): { tables: number; sources: number } {
  let count = 0;
  const sources = new Set<string>();
  for (const { connectionId, database } of tables) {
    count += 1;
    sources.add(JSON.stringify([connectionId, database]));
  }
  return { tables: count, sources: sources.size };
}

// ---------------------------------------------------------------- router state

/** Router state of `/connections/new` when the wizard sends the person there. */
export const FROM_WIZARD = { from: 'semantic-model-wizard' } as const;

/** Router state of `/semantic-models/new` after a connection was saved for the wizard. */
export interface AddedConnectionState {
  addedConnection: string;
  /**
   * The test in the form, on the values that were saved. The API does not
   * record that test on the connection: it is still untested there.
   */
  test: ConnectionTestOutcome;
}
