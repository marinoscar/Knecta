/**
 * The semantic model the last imported ontology file named (OSL.8), kept in
 * this browser for each person and ontology, so that "Choose a semantic model"
 * can point at it. The report of an import gives the name, not the id.
 */
const key = (userId: string, ontologyId: string) => `knecta.ontology.fileModel.${userId}.${ontologyId}`;

interface Stored {
  name: string | null;
  /** When that import started: an older one never replaces a newer. */
  at: string;
}

function read(userId: string, ontologyId: string): Stored | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(key(userId, ontologyId)) ?? 'null') as Stored | null;
    return stored && typeof stored.at === 'string' ? stored : null;
  } catch {
    return null;
  }
}

export const fileModelName = (userId: string, ontologyId: string): string | null => read(userId, ontologyId)?.name ?? null;

export function rememberFileModel(userId: string, ontologyId: string, name: string | null, at: string): void {
  const stored = read(userId, ontologyId);
  if (stored && stored.at > at) return;
  try {
    window.localStorage.setItem(key(userId, ontologyId), JSON.stringify({ name, at }));
  } catch {
    // Only the mark in the list is lost
  }
}
