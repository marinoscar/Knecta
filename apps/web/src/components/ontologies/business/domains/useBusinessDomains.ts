/**
 * The domains of a business layer and the layer version the domain writes
 * send as If-Match (SMQ.21). Read from `GET /business/domains`, which comes
 * from PostgreSQL and so never lags a write. Reads nothing while `enabled` is
 * false. A reader needs it for the descriptions only (#1319).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getBusinessDomains } from '../../../../services/businessOntology';
import type { BusinessDomain, BusinessDomains, DomainWriteResult } from '../../../../services/businessOntology';

export interface BusinessDomainsState {
  /** Null until read. */
  data: BusinessDomains | null;
  /** The domains, in name order; empty until read. */
  list: BusinessDomain[];
  /** Read again; resolves with what was read, or null when it failed. */
  reload: () => Promise<BusinessDomains | null>;
  /** Take the version and the domains a write returned. */
  accept: (result: DomainWriteResult) => void;
  /** What is held, or a fresh read when nothing is. */
  current: () => Promise<BusinessDomains | null>;
}

const NONE: BusinessDomain[] = [];

export function useBusinessDomains(ontologyId: string, enabled: boolean, key: unknown = 0): BusinessDomainsState {
  const [data, setData] = useState<BusinessDomains | null>(null);
  const held = useRef<BusinessDomains | null>(null);
  const seq = useRef(0);

  const set = useCallback((next: BusinessDomains | null) => {
    held.current = next;
    setData(next);
  }, []);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const read = await getBusinessDomains(ontologyId);
      if (mine === seq.current) set(read);
      return read;
    } catch {
      // The caller says what failed when it needs the version; a picker without domains still shows.
      return null;
    }
  }, [ontologyId, set]);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload, key]);

  const accept = useCallback(
    (result: DomainWriteResult) => {
      seq.current += 1;
      set({ layerVersion: result.layerVersion, domains: result.domains, unassigned: held.current?.unassigned ?? 0 });
    },
    [set],
  );

  const current = useCallback(async () => held.current ?? (await reload()), [reload]);

  return { data, list: data?.domains ?? NONE, reload, accept, current };
}

/** What a control says when the domains (and the version a write needs) could not be read. */
export const DOMAINS_NOT_LOADED_MESSAGE = 'The domains could not be loaded. Check your connection, then try again.';
