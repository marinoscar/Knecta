/**
 * Data of the dataset graph, loaded on demand (#698).
 *
 * The overview (small: names, counts and links) is asked for when a view that
 * needs it opens: the Physical view, or a business view that draws KPIs. The
 * whole graph is asked for only in the Physical view and only when it can be
 * drawn at once; a larger one loads its datasets one by one. What was loaded
 * is kept until the ontology or `reloadKey` changes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getOntologyGraph, getOntologyGraphDataset, getOntologyGraphOverview } from '../services/api';
import type { OntologyGraph, OntologyGraphDataset, OntologyGraphOverview } from '../types';
import { datasetNodeId, isLargeOverview, mostConnectedDataset } from '../components/ontologies/graph/scopedGraph';

export interface DatasetDetailState {
  data: OntologyGraphDataset | null;
  loading: boolean;
  error: string | null;
}

export interface PhysicalGraphOptions {
  ontologyId: string;
  /** A view that uses the overview is open. */
  needsOverview: boolean;
  /** The Physical view is open. */
  physical: boolean;
  /** Changes when the graph was built again: everything is loaded again. */
  reloadKey?: string;
}

export interface PhysicalGraphState {
  overview: OntologyGraphOverview | null;
  /** The whole graph; null while it loads and when the ontology is large. */
  graph: OntologyGraph | null;
  /** Too many datasets to draw at once: the view draws a part. */
  large: boolean;
  /** The overview or the whole graph could not be loaded. */
  error: string | null;
  retry: () => void;
  /** Large ontology: the datasets loaded so far, by name. */
  details: Readonly<Record<string, DatasetDetailState>>;
  /** Load one dataset, once; again after a failure. */
  loadDataset: (name: string) => void;
  /** Large ontology: the node the drawing is built around. */
  centreId: string | null;
  setCentreId: (id: string) => void;
  depth: 1 | 2;
  setDepth: (depth: 1 | 2) => void;
  /** The selected node. */
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
}

interface Stored {
  key: string;
  overview: OntologyGraphOverview | null;
  graph: OntologyGraph | null;
  error: string | null;
  details: Record<string, DatasetDetailState>;
  centreId: string | null;
  selectedId: string | null;
}

const empty = (key: string): Stored => ({ key, overview: null, graph: null, error: null, details: {}, centreId: null, selectedId: null });
const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

export function usePhysicalGraph({ ontologyId, needsOverview, physical, reloadKey = '' }: PhysicalGraphOptions): PhysicalGraphState {
  const key = `${ontologyId}|${reloadKey}`;
  const [stored, setStored] = useState<Stored>(() => empty(key));
  const [attempt, setAttempt] = useState(0);
  const [depth, setDepth] = useState<1 | 2>(1);
  const requested = useRef(new Set<string>());

  // What belongs to another ontology or an older build is not shown, and a late answer for it is dropped.
  const state = useMemo(() => (stored.key === key ? stored : empty(key)), [stored, key]);
  const keyRef = useRef(key);
  keyRef.current = key;
  const patch = useCallback((forKey: string, change: (prev: Stored) => Partial<Stored>) => {
    if (keyRef.current !== forKey) return;
    setStored((prev) => {
      const base = prev.key === forKey ? prev : empty(forKey);
      return { ...base, ...change(base) };
    });
  }, []);

  const { overview, graph, error, details } = state;
  const large = !!overview && isLargeOverview(overview);

  const wantsOverview = (needsOverview || physical) && !overview;
  useEffect(() => {
    if (!wantsOverview) return undefined;
    let live = true;
    patch(key, () => ({ error: null }));
    getOntologyGraphOverview(ontologyId)
      .then((next) => live && patch(key, () => ({ overview: next })))
      .catch((err: unknown) => live && patch(key, () => ({ error: messageOf(err, 'Failed to load the dataset graph') })));
    return () => {
      live = false;
    };
  }, [ontologyId, key, wantsOverview, attempt, patch]);

  const wantsGraph = physical && !!overview && !large && !graph;
  useEffect(() => {
    if (!wantsGraph) return undefined;
    let live = true;
    patch(key, () => ({ error: null }));
    getOntologyGraph(ontologyId)
      .then((next) => live && patch(key, () => ({ graph: next })))
      .catch((err: unknown) => live && patch(key, () => ({ error: messageOf(err, 'Failed to load the dataset graph') })));
    return () => {
      live = false;
    };
  }, [ontologyId, key, wantsGraph, attempt, patch]);

  const loadDataset = useCallback(
    (name: string) => {
      // Per key: a dataset loaded before a rebuild is loaded again after it.
      const asked = `${key}|${name}`;
      if (requested.current.has(asked)) return;
      requested.current.add(asked);
      const put = (detail: DatasetDetailState) => patch(key, (prev) => ({ details: { ...prev.details, [name]: detail } }));
      put({ data: null, loading: true, error: null });
      getOntologyGraphDataset(ontologyId, name)
        .then((data) => put({ data, loading: false, error: null }))
        .catch((err: unknown) => {
          requested.current.delete(asked);
          put({ data: null, loading: false, error: messageOf(err, 'Failed to load the dataset') });
        });
    },
    [ontologyId, key, patch],
  );

  const defaultCentre = useMemo(() => {
    const name = overview && large ? mostConnectedDataset(overview) : null;
    return name === null ? null : datasetNodeId(name);
  }, [overview, large]);

  const setCentreId = useCallback((id: string) => patch(key, () => ({ centreId: id })), [key, patch]);
  const setSelectedId = useCallback((id: string | null) => patch(key, () => ({ selectedId: id })), [key, patch]);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);

  return {
    overview,
    graph,
    large,
    error,
    retry,
    details,
    loadDataset,
    centreId: state.centreId ?? defaultCentre,
    setCentreId,
    depth,
    setDepth,
    selectedId: state.selectedId,
    setSelectedId,
  };
}
