/**
 * How much people query the tables of the chosen connections (#1349), read when
 * the step "Tables" opens. Only connections whose query history is switched on,
 * readable and part of this draft are asked; nothing here holds the step up.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { catalogErrorMessage, getCatalogUsage, type CatalogConnection, type CatalogUsage } from '../../../services/catalog';
import type { TableReference } from '../../../types';
import { useConnectionHistories } from './useConnectionHistories';
import { tableKey } from './useTableSelection';

export type UsageAnswer = { status: 'loading' } | { status: 'ready'; usage: CatalogUsage } | { status: 'failed'; message: string };

/** A connection whose use can be read. */
export interface UsedConnection {
  id: string;
  name: string;
  /** Of the answer; until it is there, those of the connection's setting. */
  days: number;
  answer: UsageAnswer;
}

export interface TableUsage {
  /** Those of one connection, or of all. Empty: the filter is not shown. */
  within: (connectionId: string | null) => UsedConnection[];
  /** By connection; the same object until an answer comes. */
  answers: Readonly<Record<string, UsageAnswer>>;
  /** Undefined when nothing is known of the table. */
  queriesOf: (table: TableReference) => number | undefined;
  /** Asks these connections again. */
  reload: (connectionIds: readonly string[]) => void;
}

const LOADING: UsageAnswer = { status: 'loading' };

export function useTableUsage(sources: readonly CatalogConnection[], choices: Readonly<Record<string, boolean>>): TableUsage {
  // Files keep no history, and one left out of this draft is not read
  const histories = useConnectionHistories(sources.filter((c) => c.kind === 'warehouse' && choices[c.id] !== false).map((c) => c.id));
  const readable = sources.flatMap((c) => {
    const state = choices[c.id] === false ? undefined : histories.stateOf(c.id);
    if (state?.status !== 'ready') return [];
    const { available, supported, enabled, access, days } = state.history;
    return available && supported && enabled && access === 'yes' ? [{ id: c.id, name: c.name, days }] : [];
  });

  const [answers, setAnswers] = useState<Readonly<Record<string, UsageAnswer>>>({});
  const asked = useRef(new Set<string>());
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const reload = useCallback((ids: readonly string[]) => {
    setAnswers((a) => ({ ...a, ...Object.fromEntries(ids.map((id) => [id, LOADING])) }));
    for (const id of ids) {
      asked.current.add(id);
      void getCatalogUsage(id)
        .then((usage): UsageAnswer => ({ status: 'ready', usage }))
        .catch((err: unknown): UsageAnswer => ({ status: 'failed', message: catalogErrorMessage(err) }))
        .then((answer) => {
          if (live.current) setAnswers((a) => ({ ...a, [id]: answer }));
        });
    }
  }, []);

  const key = readable.map((c) => c.id).join('\n');
  useEffect(() => {
    const added = key.split('\n').filter((id) => id && !asked.current.has(id));
    if (added.length > 0) reload(added);
  }, [key, reload]);

  const queries = useMemo(() => {
    const map = new Map<string, number>();
    for (const [connectionId, answer] of Object.entries(answers)) {
      if (answer.status !== 'ready') continue;
      for (const t of answer.usage.tables) map.set(tableKey({ connectionId, database: t.database, schema: t.schema, table: t.table }), t.queries);
    }
    return map;
  }, [answers]);

  return {
    within: (connectionId) =>
      readable
        .filter((c) => connectionId === null || c.id === connectionId)
        .map((c) => {
          const answer = answers[c.id] ?? LOADING;
          return { ...c, days: answer.status === 'ready' ? answer.usage.days : c.days, answer };
        }),
    answers,
    queriesOf: (table) => queries.get(tableKey(table)),
    reload,
  };
}

/** "Queried in 90 days"; the connections may look back over different times. */
export function queriedLabel(connections: readonly UsedConnection[]): string {
  const days = new Set(connections.map((c) => c.days));
  return days.size === 1 ? `Queried in ${[...days][0]} days` : 'Queried recently';
}
