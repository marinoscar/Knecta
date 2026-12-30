/**
 * Many tables at once (#1343): what a search finds, a whole schema, or what the
 * documents name. The server lists them now and the draft keeps that list, so a
 * table the source gets later does not join by itself.
 */
import { useRef, useState } from 'react';
import { MAX_RUN_TABLES, catalogErrorMessage, catalogReasonText, resolveCatalogTables, schemaLabel, type CatalogFilter, type CatalogPartial } from '../../../services/catalog';
import { hasErrorCode } from '../../../services/errorCodes';
import { listTablesInDocuments, type AddedWay } from '../../../services/semanticModelDrafts';
import { tableKey, type SelectedTable, type TableSelection } from './useTableSelection';

/** What the step says about the last action. `undo`: tables were taken away and can come back. */
export interface Notice {
  severity: 'info' | 'warning' | 'error';
  text: string;
  undo?: boolean;
}

/** Tables of the documents asked for at once. */
const DOCUMENTS_PAGE = 100;

const DOCUMENTS = 'documents';
const filterKey = (filter: CatalogFilter) => JSON.stringify([[...filter.connectionIds].sort(), filter.database, filter.schema, filter.type, filter.q]);
const n = (v: number) => v.toLocaleString('en-US');
export const countedTables = (v: number) => `${n(v)} ${v === 1 ? 'table' : 'tables'}`;

/** "Almacén de ventas: it could not be read in time or at all" for each connection that did not answer. */
export const partialText = (partial: readonly CatalogPartial[], nameOf: (connectionId: string) => string, inDocuments = false) =>
  partial
    // With documents there is no search to make longer
    .map(({ connectionId, reason }) => `${nameOf(connectionId)}: ${inDocuments && reason === 'too_many_matches' ? 'it has too many tables with these names' : catalogReasonText(reason)}`)
    .join('. ');

interface Found {
  items: readonly SelectedTable[];
  partial: readonly CatalogPartial[];
  /** What was found and cannot be added, in words. */
  leftOut?: string;
}

export function useSelectMany(selection: TableSelection, tell: (notice: Notice | null) => void, nameOf: (connectionId: string) => string) {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  /** Filters the server refused because they match more than a model takes. */
  const [tooLarge, setTooLarge] = useState<ReadonlySet<string>>(new Set());
  /** Raised when the selection is cleared: what was still being listed then adds nothing. */
  const generation = useRef(0);

  const run = async (key: string, way: AddedWay, find: () => Promise<Found>, whole?: string) => {
    const mine = generation.current;
    tell(null);
    setPending((p) => new Set(p).add(key));
    try {
      const { items, partial, leftOut } = await find();
      if (mine !== generation.current) return;
      if (whole && partial.length > 0) {
        tell({ severity: 'error', text: `${whole} could not be read as a whole, so nothing was added. ${partialText(partial, nameOf)}.` });
        return;
      }
      const { added, refused } = selection.add(items.map((t) => ({ ...t, ...way })));
      const known = items.length - added;
      const said = items.length === 0 ? 'There is no table to select.' : added === 0 ? 'All of these tables were selected already.' : `${countedTables(added)} added.${known > 0 ? ` ${n(known)} ${known === 1 ? 'was' : 'were'} selected already.` : ''}`;
      if (refused) tell({ severity: 'warning', text: refused });
      else if (partial.length > 0) tell({ severity: 'warning', text: `${said} Not everything could be searched. ${partialText(partial, nameOf, key === DOCUMENTS)}.` });
      else tell({ severity: leftOut ? 'warning' : 'info', text: leftOut ? `${said} ${leftOut}` : said });
    } catch (err) {
      if (mine !== generation.current) return;
      if (hasErrorCode(err, 'SELECTION_TOO_LARGE')) setTooLarge((t) => new Set(t).add(key));
      tell({
        severity: 'error',
        text: whole && hasErrorCode(err, 'SELECTION_TOO_LARGE') ? `${whole} has more than ${n(MAX_RUN_TABLES)} tables, the most a model takes. Open it and pick, or search in it.` : catalogErrorMessage(err),
      });
    } finally {
      setPending((p) => new Set([...p].filter((k) => k !== key)));
    }
  };

  /** Everything a filter matches: a whole schema when it names nothing else. */
  const addFilter = (filter: CatalogFilter) => {
    const whole = !filter.q && !filter.type && filter.schema !== undefined;
    const way: AddedWay = whole ? { via: 'schema' } : filter.q ? { via: 'search', q: filter.q } : {};
    return run(filterKey(filter), way, () => resolveCatalogTables(filter), whole ? schemaLabel(filter.schema as string) : undefined);
  };

  /** Every table the documents of the draft name, page after page; `all` when the page on screen has them all. */
  const addDocuments = (draftId: string, all: Found | null) =>
    run(DOCUMENTS, { via: 'documents' }, async () => {
      if (all) return all;
      const found = new Map<string, SelectedTable>();
      const partial = new Map<string, CatalogPartial>();
      for (let page = 1, pages = 1; page <= pages; page += 1) {
        const answer = await listTablesInDocuments(draftId, { page, pageSize: DOCUMENTS_PAGE });
        pages = Math.min(answer.totalPages, MAX_RUN_TABLES / DOCUMENTS_PAGE);
        for (const { connectionId, database, schema, table } of answer.items) found.set(tableKey({ connectionId, database, schema, table }), { connectionId, database, schema, table });
        for (const p of answer.partial) partial.set(p.connectionId, p);
      }
      return { items: [...found.values()], partial: [...partial.values()] };
    });

  /** The queried tables of a search that still exist (#1349); without a search text they count as picked. */
  const addQueried = (key: string, q: string, find: () => Promise<Found>) => run(key, q ? { via: 'search', q } : {}, find);

  return {
    addFilter,
    addDocuments,
    addQueried,
    isAdding: (what: CatalogFilter | string) => pending.has(typeof what === 'string' ? what : filterKey(what)),
    adding: pending.size > 0,
    isTooLarge: (filter: CatalogFilter) => tooLarge.has(filterKey(filter)),
    dropPending: () => {
      generation.current += 1;
    },
  };
}
