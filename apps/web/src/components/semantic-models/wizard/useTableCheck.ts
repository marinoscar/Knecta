/**
 * Whether queried tables are still in the catalog (#1349). The query history
 * names tables that may be dropped since, or that the connection may not read,
 * and does not tell a view from a table. The catalog is asked schema by schema,
 * and only for the tables on screen or the ones about to be selected.
 */
import { useEffect, useRef, useState } from 'react';
import { catalogErrorMessage, listCatalogColumns, resolveCatalogTables, type CatalogFilter, type CatalogTableType } from '../../../services/catalog';
import { hasErrorCode } from '../../../services/errorCodes';
import type { TableReference } from '../../../types';
import { partialText } from './useSelectMany';
import { schemaKey, tableKey } from './useTableSelection';

/** Requests at the same time. */
const AT_ONCE = 4;

export type TableCheck =
  /** Without a type when the schema is too large to be listed. */
  | { state: 'found'; type?: CatalogTableType; columnCount?: number }
  | { state: 'gone' }
  /** Its schema holds more tables than one answer takes. */
  | { state: 'too_large' }
  | { state: 'failed'; message: string };

type Listed = ReadonlyMap<string, TableCheck> | 'gone' | 'too_large';

async function eachOf<T>(items: readonly T[], work: (item: T) => Promise<void>) {
  const waiting = [...items];
  const worker = async () => {
    for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) await work(item);
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker));
}

export function useTableCheck(nameOf: (connectionId: string) => string) {
  /** What was asked already; a failure is not kept. */
  const memory = useRef(new Map<string, Promise<unknown>>());

  const once = <T,>(key: string, ask: () => Promise<T>): Promise<T> => {
    const known = memory.current.get(key) as Promise<T> | undefined;
    if (known) return known;
    const asked = ask();
    memory.current.set(key, asked);
    asked.catch(() => {
      if (memory.current.get(key) === asked) memory.current.delete(key);
    });
    return asked;
  };

  const list = (filter: CatalogFilter): Promise<Listed> =>
    once(JSON.stringify(filter), async () => {
      try {
        const { items, partial } = await resolveCatalogTables(filter);
        // A table missing from half an answer is not a table that is gone
        if (partial.length > 0) throw new Error(`${partialText(partial, nameOf)}.`);
        return new Map(items.map((t) => [tableKey(t), { state: 'found', type: t.type, columnCount: t.columnCount }]));
      } catch (err) {
        if (hasErrorCode(err, 'SELECTION_TOO_LARGE')) return 'too_large';
        if (hasErrorCode(err, 'DATABASE_NOT_FOUND')) return 'gone';
        throw err;
      }
    });

  /** `q` is the search the tables came from: it makes a schema that is too large small enough. */
  const checkSchema = async (tables: readonly TableReference[], q: string): Promise<Map<string, TableCheck>> => {
    const { connectionId, database, schema } = tables[0];
    const whole: CatalogFilter = { connectionIds: [connectionId], database, schema };
    let listed = await list(whole);
    if (listed === 'too_large' && q) listed = await list({ ...whole, q });
    return new Map(tables.map((t) => [tableKey(t), typeof listed === 'string' ? { state: listed } : (listed.get(tableKey(t)) ?? { state: 'gone' })]));
  };

  const bySchema = (tables: readonly TableReference[]) => {
    const groups = new Map<string, TableReference[]>();
    for (const t of tables) {
      const key = schemaKey(t.connectionId, t.database, t.schema);
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    return [...groups.values()];
  };

  return {
    /** All of them, or it rejects: nothing is selected on half an answer. */
    checkAll: async (tables: readonly TableReference[], q: string): Promise<ReadonlyMap<string, TableCheck>> => {
      const checks = new Map<string, TableCheck>();
      await eachOf(bySchema(tables), async (group) => {
        for (const [key, check] of await checkSchema(group, q)) checks.set(key, check);
      });
      return checks;
    },
    /** A page of tables, told as they come; in a schema that is too large each table is asked for by itself. */
    checkPage: async (tables: readonly TableReference[], q: string, tell: (checks: ReadonlyMap<string, TableCheck>) => void) => {
      const single: TableReference[] = [];
      const failed = (group: readonly TableReference[], err: unknown) => tell(new Map(group.map((t) => [tableKey(t), { state: 'failed', message: catalogErrorMessage(err) }])));
      await eachOf(bySchema(tables), async (group) => {
        try {
          const checks = await checkSchema(group, q);
          single.push(...group.filter((t) => checks.get(tableKey(t))?.state === 'too_large'));
          tell(new Map([...checks].filter(([, check]) => check.state !== 'too_large')));
        } catch (err) {
          failed(group, err);
        }
      });
      await eachOf(single, async (t) => {
        try {
          const columns = await once(tableKey(t), () => listCatalogColumns(t));
          tell(new Map([[tableKey(t), columns.length > 0 ? { state: 'found', columnCount: columns.length } : { state: 'gone' }]]));
        } catch (err) {
          failed([t], err);
        }
      });
    },
    forget: () => memory.current.clear(),
  };
}

export type TableChecker = ReturnType<typeof useTableCheck>;

/** The checks of the page on screen; a table without one is still being looked for. */
export function usePageCheck(checker: TableChecker, tables: readonly TableReference[], q: string) {
  const [checks, setChecks] = useState<ReadonlyMap<string, TableCheck>>(new Map());
  const [attempt, setAttempt] = useState(0);
  const latest = useRef({ checker, tables, q });
  latest.current = { checker, tables, q };

  const key = JSON.stringify([tables.map(tableKey), q]);
  useEffect(() => {
    let live = true;
    const now = latest.current;
    // What failed before is looked for again
    setChecks((before) => new Map([...before].filter(([, check]) => check.state !== 'failed')));
    void now.checker.checkPage(now.tables, now.q, (told) => {
      if (live) setChecks((before) => new Map([...before, ...told]));
    });
    return () => {
      live = false;
    };
  }, [key, attempt]);

  return {
    checks,
    again: () => {
      checker.forget();
      setChecks(new Map());
      setAttempt((v) => v + 1);
    },
  };
}
