/** What the step "Tables" is looking at (#1343): the search and its scope, and the place in the lists. It lives above the steps, like the selection. */
import { useState } from 'react';
import type { CatalogConnection, CatalogFilter, CatalogSchema, CatalogTableType } from '../../../services/catalog';
import { useDebounced } from '../tables';
import { CATALOG_SEARCH_DELAY_MS } from './useCatalogLevel';

/** The shortest text that is searched for. */
export const MIN_SEARCH = 2;

export interface TableScope {
  /** Null: every chosen connection. */
  connectionId: string | null;
  database: string | null;
  schema: string | null;
  type: CatalogTableType | null;
}

/** Null fields are not chosen yet: the first connection, its saved database, no schema. */
interface BrowsePlace {
  connectionId: string | null;
  database: string | null;
  schema: CatalogSchema | null;
}

const ANYWHERE: TableScope = { connectionId: null, database: null, schema: null, type: null };

export function useTableFinder(sources: readonly CatalogConnection[]) {
  const [state, setState] = useState({ typed: '', scope: ANYWHERE, documents: false, queried: false });
  /** The page belongs to what is listed: another list starts at its first. */
  const [paged, setPaged] = useState({ list: '', page: 1 });
  const [place, setPlace] = useState<BrowsePlace>({ connectionId: null, database: null, schema: null });
  /** Raised when a schema is opened: the list of tables then takes the focus. */
  const [opened, setOpened] = useState(0);
  /** Databases per connection, as far as a whole list told. */
  const [databaseCounts, setDatabaseCounts] = useState<Readonly<Record<string, number>>>({});

  const has = (id: string | null) => sources.some((c) => c.id === id);
  const only = sources.length === 1 ? sources[0].id : null;
  // A connection may have been taken out in the step before
  const scope: TableScope = has(state.scope.connectionId) ? state.scope : { ...ANYWHERE, type: state.scope.type, connectionId: only };
  const browse: BrowsePlace = has(place.connectionId) ? place : { connectionId: scope.connectionId ?? sources[0]?.id ?? null, database: null, schema: null };

  const text = state.typed.trim();
  const settled = useDebounced(text, CATALOG_SEARCH_DELAY_MS);
  const q = text.length >= MIN_SEARCH && settled.length >= MIN_SEARCH ? settled : '';
  // A single schema can be listed without a word; anything larger is searched
  const asks = (q !== '' || scope.schema !== null) && sources.length > 0;
  const filter: CatalogFilter | null = asks
    ? {
        connectionIds: scope.connectionId ? [scope.connectionId] : sources.map((c) => c.id),
        ...(scope.database !== null && { database: scope.database }),
        ...(scope.schema !== null && { schema: scope.schema }),
        ...(scope.type && { type: scope.type }),
        ...(q && { q }),
      }
    : null;

  const list = state.documents ? 'documents' : state.queried ? JSON.stringify(['queried', q, scope]) : JSON.stringify(filter);

  return {
    typed: state.typed,
    scope,
    documents: state.documents,
    /** Only the tables people query (#1349); it stays on while the search and the place change. */
    queried: state.queried,
    /** The text searched for, empty below `MIN_SEARCH`. */
    q,
    page: paged.list === list ? paged.page : 1,
    filter,
    /** The person still types: `filter` is of the text before. */
    settling: text.length >= MIN_SEARCH && text !== q,
    browse,
    opened,
    databaseCounts,
    setTyped: (typed: string) => setState((s) => ({ ...s, typed, documents: false })),
    /** The levels below a changed one start again. */
    setScope: (next: Partial<TableScope>) => {
      const below = 'connectionId' in next ? { database: null, schema: null } : 'database' in next ? { schema: null } : {};
      setState((s) => ({ ...s, scope: { ...scope, ...below, ...next }, documents: false }));
      if (next.connectionId) setPlace({ connectionId: next.connectionId, database: null, schema: null });
    },
    setDocuments: (documents: boolean) => setState((s) => ({ ...s, documents, queried: false })),
    setQueried: (queried: boolean) => setState((s) => ({ ...s, queried, documents: false })),
    setPage: (page: number) => setPaged({ list, page }),
    setBrowse: (next: Partial<BrowsePlace>) => {
      const below = 'connectionId' in next ? { database: null, schema: null } : 'database' in next ? { schema: null } : {};
      setPlace({ ...browse, ...below, ...next });
    },
    /** Lists the tables of a schema in place of a search. */
    openSchema: (connectionId: string, database: string, schema: string) => {
      setState({ typed: '', scope: { connectionId, database, schema, type: null }, documents: false, queried: false });
      setPaged({ list: '', page: 1 });
      setOpened((v) => v + 1);
    },
    countDatabases: (connectionId: string, count: number) => setDatabaseCounts((c) => (c[connectionId] === count ? c : { ...c, [connectionId]: count })),
  };
}

export type TableFinder = ReturnType<typeof useTableFinder>;
