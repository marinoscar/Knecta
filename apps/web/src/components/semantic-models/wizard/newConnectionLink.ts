/** The way from the step "Connections" to the New connection page and back (#895). Router state: ids and counts only. */
export const NEW_CONNECTION = '/connections/new';

/** Marks the router state of `/connections/new` when the wizard sends the person there. */
export const FROM_WIZARD = { from: 'semantic-model-wizard' } as const;

export interface FromWizardState {
  from: (typeof FROM_WIZARD)['from'];
  /** The draft the person returns to. */
  draftId: string;
  /** How much is chosen in it. */
  tables: number;
  sources: number;
}

/** Router state of `/semantic-models/new?draft=...` after a connection was saved for the wizard. */
export interface AddedConnectionState {
  addedConnection: string;
}

export const draftPath = (draftId: string): string => `/semantic-models/new?${new URLSearchParams({ draft: draftId }).toString()}`;
