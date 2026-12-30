/**
 * The query history of a connection as evidence (#1349), over several runs:
 * a run reads what is newer than the last run read, and its claims are added
 * to those of the model. Pure.
 */
import { claimIdentity, limitClaims, mergeClaim } from './aggregate';
import { tableId, type ClaimSubject, type EvidenceClaim } from './claims';

/** What of a model's history claims a read replaces: everything, or the claims that name one of some tables (`tableId`). */
export type FreshTables = 'all' | ReadonlySet<string>;

/** What a run read of the history of one connection, and how it joins the claims of its model. Ids, names of tables and times only. */
export interface HistoryRead {
  connectionId: string;
  /** All sources of the run on this connection. */
  sourceKeys: string[];
  /** The time a former run had read to, on which this read builds; null when it read everything. */
  from: Date | null;
  /** The new end of what has been read. */
  until: Date;
  fresh: FreshTables;
  /** The settings of the connection it was read with: after another change of them, the next run reads everything again. */
  settingsAt: Date;
  windowDays: number;
  /** The tables it looked for (`tableId`). */
  tables: string[];
}

export const namesTable = (claim: { subject: ClaimSubject }, tables: ReadonlySet<string>): boolean => claim.subject.tables.some((t) => tables.has(tableId(t)));

/** The history claims of a model after a read: no statement is in both `stored` and `added`, except for a claim that is replaced. */
export function mergeHistoryClaims(stored: readonly EvidenceClaim[], added: readonly EvidenceClaim[], fresh: FreshTables): EvidenceClaim[] {
  const merged = new Map((fresh === 'all' ? [] : stored.filter((c) => !namesTable(c, fresh))).map((c) => [claimIdentity(c), c]));
  for (const claim of added) {
    const known = merged.get(claimIdentity(claim));
    merged.set(claimIdentity(claim), known ? mergeClaim(known, claim) : claim);
  }
  return limitClaims([...merged.values()]).claims;
}
