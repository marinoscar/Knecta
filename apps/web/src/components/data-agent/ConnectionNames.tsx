import { createContext, useCallback, useContext, type ReactNode } from 'react';
import type { DataChatMessage } from '../../types';

type NameOf = (key: string) => string;

const ConnectionNamesContext = createContext<NameOf>((key) => key);

/** The name of a connection by its source key; the key itself when nothing names it (#649). */
export const useConnectionName = (): NameOf => useContext(ConnectionNamesContext);

/** Names the connections below it, from the semantic model (`useModelSources`). */
export function ConnectionNames({ nameOf, children }: { nameOf: NameOf; children: ReactNode }) {
  return <ConnectionNamesContext.Provider value={nameOf}>{children}</ConnectionNamesContext.Provider>;
}

/** The labels an answer stored for its connections, for the keys nothing above names. */
export function MessageConnectionNames({ sources, children }: { sources: NonNullable<DataChatMessage['metadata']>['sourcesUsed']; children: ReactNode }) {
  const outer = useConnectionName();
  const nameOf = useCallback(
    (key: string) => {
      const name = outer(key);
      return name === key ? (sources?.find((s) => s.sourceKey === key)?.label ?? key) : name;
    },
    [outer, sources],
  );
  return <ConnectionNames nameOf={nameOf}>{children}</ConnectionNames>;
}
