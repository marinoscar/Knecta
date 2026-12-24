/**
 * The connection each dataset of an ontology is on, by name (#648), for the
 * sentence under the value index. Nothing is asked for on its own: `load`
 * reads the small overview of the graph (#698) and the names from the
 * semantic model, and is called only when a connection has to be named, which
 * happens only over several connections. An overview the graph panel has
 * loaded (`keep`) is used instead of a second request.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { hasSeveralSources } from '../components/ontologies/graph/graphModel';
import { getOntologyGraphOverview } from '../services/api';
import type { Ontology, OntologyGraphOverview } from '../types';
import { useModelSources } from './useModelSources';

export interface DatasetConnections {
  /** The name of the connection a dataset is on; null while or when it is not known. */
  connectionOf: (dataset: string) => string | null;
  /** A connection has to be named: read what is missing. Never rejects. */
  load: () => void;
  /** An overview another part of the page has loaded. */
  keep: (overview: OntologyGraphOverview) => void;
}

export function useDatasetConnections(ontology: Ontology | null): DatasetConnections {
  const id = ontology?.id ?? null;
  // A new build can move a dataset to another connection: then the overview is read again.
  const version = ontology ? `${ontology.id}|${ontology.build?.finishedAt ?? ontology.updatedAt}` : null;
  const [overview, setOverview] = useState<OntologyGraphOverview | null>(null);
  const [neededFor, setNeededFor] = useState<string | null>(null);
  const versionRef = useRef(version);
  versionRef.current = version;
  /** The version whose overview is there or asked for. */
  const asked = useRef<string | null>(null);

  const keep = useCallback((next: OntologyGraphOverview) => {
    asked.current = versionRef.current;
    setOverview(next);
  }, []);
  const load = useCallback(() => {
    if (!id) return;
    setNeededFor(id);
    if (asked.current === version) return;
    asked.current = version;
    getOntologyGraphOverview(id).then(
      (next) => asked.current === version && setOverview(next),
      // Asked again the next time it is needed.
      () => {
        if (asked.current === version) asked.current = null;
      },
    );
  }, [id, version]);

  const keys = useMemo(() => {
    const datasets = overview && overview.ontologyId === id ? overview.datasets : [];
    return new Map(datasets.flatMap((d): Array<[string, string]> => (d.sourceKey ? [[d.name, d.sourceKey]] : [])));
  }, [overview, id]);
  const { nameOf } = useModelSources(ontology?.semanticModelId, id !== null && neededFor === id && hasSeveralSources(keys));
  const connectionOf = useCallback(
    (dataset: string) => {
      const key = keys.get(dataset);
      return key ? nameOf(key) : null;
    },
    [keys, nameOf],
  );
  return { connectionOf, load, keep };
}
