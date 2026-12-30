// Every word about where an element comes from (#1348): the lines of "Where this comes from" and the
// short form of a list. Pure.
import type { ProvenanceEntry } from '../../../services/semanticModelElements';
import type { ContextPart } from '../../../services/semanticModelSuggestions';
import { formatDate } from '../../../ui/time';
import { n, plural } from '../runs/runReport';

/** The names of the parts still in the context, by id; null when they could not be read. */
export type PartNames = ReadonlyMap<string, string> | null;

export const partNames = (parts: readonly Pick<ContextPart, 'id' | 'fileName' | 'title'>[]): Map<string, string> => new Map(parts.map((p) => [p.id, p.fileName || p.title]));

export interface ProvenanceLine {
  kind: ProvenanceEntry['kind'];
  text: string;
  /** The section of the context to open; absent when there is none, or its part is gone. */
  sectionId?: string;
}

/** "page 12", "pages 12 to 14", or null. */
export function pagesText(from?: number | null, to?: number | null): string | null {
  if (from == null) return null;
  return to == null || to === from ? `page ${n(from)}` : `pages ${n(from)} to ${n(to)}`;
}

/** The part was deleted from the context since. */
const isGone = (entry: ProvenanceEntry, names: PartNames) => entry.partId !== undefined && names !== null && !names.has(entry.partId);
const nameOf = (entry: ProvenanceEntry, names: PartNames, unnamed: string) => names?.get(entry.partId ?? '') || unnamed;

/** One entry as a line; null for a kind this version does not know. */
function lineText(entry: ProvenanceEntry, names: PartNames): string | null {
  const gone = isGone(entry, names);
  const seen = (one: string, many: string) => (entry.statements ? `, seen in ${plural(entry.statements, one, many)}` : '');
  switch (entry.kind) {
    case 'note':
      return gone ? 'A note that is no longer in the context' : 'Your notes';
    case 'document':
      return gone ? 'A document that is no longer in the context' : [nameOf(entry, names, 'A document of the context'), pagesText(entry.pageFrom, entry.pageTo)].filter(Boolean).join(', ');
    case 'view':
      return entry.viewName ? `The view ${entry.viewName}` : 'A view of the database';
    case 'sql_file':
      return `${gone ? 'A SQL file that is no longer in the context' : nameOf(entry, names, 'A SQL file of the context')}${seen('statement', 'statements')}`;
    case 'query_history':
      return `Past queries of the database${seen('query', 'queries')}${entry.lastSeen ? `, last on ${formatDate(entry.lastSeen)}` : ''}`;
    case 'catalog':
      return 'Declared in the database';
    case 'profile':
      return 'The data itself';
    default:
      return null;
  }
}

/**
 * The lines of an element, one per entry. Several passages of one text that
 * read the same are numbered, so each can be opened; lines that read the same
 * and open nothing are one.
 */
export function provenanceLines(entries: readonly ProvenanceEntry[], names: PartNames): ProvenanceLine[] {
  const lines = entries.flatMap((entry): ProvenanceLine[] => {
    const text = lineText(entry, names);
    return text === null ? [] : [{ kind: entry.kind, text, ...(entry.sectionId && !isGone(entry, names) ? { sectionId: entry.sectionId } : {}) }];
  });
  const kept = lines.filter((line, i) => line.sectionId || lines.findIndex((other) => !other.sectionId && other.text === line.text) === i);
  return kept.map((line) => {
    const same = kept.filter((other) => other.sectionId && other.text === line.text);
    return line.sectionId && same.length > 1 ? { ...line, text: `${line.text}, passage ${same.indexOf(line) + 1} of ${same.length}` } : line;
  });
}

/** Phrases of one line in a list. */
const IN_SHORT = 3;

function phrase(entry: ProvenanceEntry, names: PartNames): string | null {
  // In few words, a source that is gone says nothing
  if (isGone(entry, names)) return null;
  switch (entry.kind) {
    case 'note':
      return 'follows your notes';
    case 'document': {
      const name = nameOf(entry, names, 'a document');
      const pages = pagesText(entry.pageFrom, entry.pageTo);
      return pages ? `described on ${pages} of ${name}` : `described in ${name}`;
    }
    case 'view':
      return entry.viewName ? `used in the view ${entry.viewName}` : 'used in a view';
    case 'sql_file': {
      const name = nameOf(entry, names, 'a SQL file');
      return entry.statements ? `seen in ${plural(entry.statements, 'statement', 'statements')} of ${name}` : `seen in ${name}`;
    }
    case 'query_history':
      return entry.statements ? `seen in ${plural(entry.statements, 'query', 'queries')}` : 'seen in past queries';
    case 'catalog':
      return 'declared in the database';
    // The proof beside it says what the data shows
    default:
      return null;
  }
}

/** "Seen in 9 statements of consultas.sql · described on page 14 of Diccionario.pdf", or null when nothing is known. */
export function provenanceInShort(entries: readonly ProvenanceEntry[] | null | undefined, names: PartNames): string | null {
  const phrases = [...new Set((entries ?? []).flatMap((entry) => phrase(entry, names) ?? []))].slice(0, IN_SHORT);
  return phrases.length === 0 ? null : phrases.join(' · ').replace(/^./, (c) => c.toUpperCase());
}
