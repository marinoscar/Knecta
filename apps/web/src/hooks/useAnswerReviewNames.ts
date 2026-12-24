import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getOntologyGraphOverview } from '../services/api';
import { getConceptAttributes, listConcepts } from '../services/businessOntology';

export interface ReviewNameOption {
  name: string;
  label?: string | null;
}

export interface ReviewNames {
  options: ReviewNameOption[];
  loading: boolean;
  error: string | null;
  /** The stored names that are not in the ontology any more. */
  stale: ReadonlySet<string>;
  /** The list was opened: loads it when needed, and tries again after a failure. */
  open: () => void;
}

const NONE: ReadonlySet<string> = new Set();
/** Concepts offered per search; typing narrows the rest. */
const CONCEPT_PAGE = 50;
const SEARCH_DEBOUNCE_MS = 300;

/** The dataset names of an ontology, and which of `stored` are gone. */
export function useReviewDatasets(ontologyId: string, stored: readonly string[]): ReviewNames {
  const [options, setOptions] = useState<ReviewNameOption[] | null>(null);
  // Some datasets were left out: a name that is not listed may still exist.
  const [partial, setPartial] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    getOntologyGraphOverview(ontologyId)
      .then((overview) => {
        if (!live) return;
        const datasets = overview.datasets.map(({ name, label }) => ({ name, label }));
        setPartial(overview.datasets.length < overview.totals.datasets);
        setOptions(datasets.sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name)));
      })
      .catch(() => live && setError("Couldn't load the datasets."));
    return () => {
      live = false;
    };
  }, [ontologyId, attempt]);

  const stale = useMemo(() => {
    if (!options || partial) return NONE;
    const known = new Set(options.map((o) => o.name));
    return new Set(stored.filter((s) => !known.has(s)));
  }, [options, partial, stored]);

  const open = () => {
    if (error) setAttempt((a) => a + 1);
  };
  return { options: options ?? [], loading: options === null && error === null, error, stale, open };
}

/**
 * Concepts by search, one page at a time (never the whole layer), and which
 * of `stored` are gone. Nothing is listed until `open` is called.
 */
export function useReviewConcepts(ontologyId: string, stored: readonly string[]): ReviewNames & { search: (text: string) => void } {
  const [query, setQuery] = useState<string | null>(null);
  const [options, setOptions] = useState<ReviewNameOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState<ReadonlySet<string>>(NONE);
  const [attempt, setAttempt] = useState(0);
  const storedRef = useRef(stored);

  useEffect(() => {
    const names = [...storedRef.current];
    if (names.length === 0) return undefined;
    let live = true;
    // One small request answers which names exist: it leaves out a name that is not a concept.
    getConceptAttributes(ontologyId, names)
      .then((res) => {
        const known = new Set(res.items.map((i) => i.concept));
        if (live) setStale(new Set(names.filter((n) => !known.has(n))));
      })
      .catch(() => undefined); // Not known: nothing is marked, and saving still checks the names.
    return () => {
      live = false;
    };
  }, [ontologyId]);

  useEffect(() => {
    if (query === null) return undefined;
    let live = true;
    setLoading(true);
    const timer = setTimeout(
      () => {
        listConcepts(ontologyId, { q: query, pageSize: CONCEPT_PAGE, sort: 'name' })
          .then((res) => {
            if (!live) return;
            setOptions(res.items.map((c) => ({ name: c.name, label: c.displayName })));
            setError(null);
          })
          .catch(() => {
            if (!live) return;
            setOptions([]);
            setError("Couldn't load the concepts.");
          })
          .finally(() => live && setLoading(false));
      },
      query === '' ? 0 : SEARCH_DEBOUNCE_MS,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ontologyId, query, attempt]);

  const open = () => {
    setQuery((q) => q ?? '');
    if (error) setAttempt((a) => a + 1);
  };
  const search = useCallback((text: string) => setQuery(text.trim()), []);
  return { options, loading, error, stale, open, search };
}
