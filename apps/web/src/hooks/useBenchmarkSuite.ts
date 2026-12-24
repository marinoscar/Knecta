// The data of a suite page (`/admin/settings/benchmarks/suites/:key`, issue #251,
// docs/specs/BENCHMARKS.md §5, §11.6): the suite and its layers, the changes
// from factory, the benchmarks run on it, and the details of its semantic model
// and ontology (counts). Each part loads on its own, so one failing endpoint
// leaves the others on screen. While the suite is installing, reloading or
// restoring, or a benchmark on it is queued or running, it reloads every 5 s.
// While only its ontology is being built (a rebuild, #696), it asks for the
// ontology alone, and reloads everything once when the build ends.
import { useCallback, useEffect, useRef, useState } from 'react';

import { getBenchmarkSuite, getBenchmarkSuiteChanges, getBenchmarks } from '../services/benchmarks';
import { getOntology, getSemanticModel } from '../services/api';
import { SUITE_BUSY_STATES, isBenchmarkLive, type BenchmarkListItem, type BenchmarkSuiteChanges, type BenchmarkSuiteDetail } from '../types/benchmarks';
import type { Ontology, SemanticModel } from '../types';
import { isOntologyBuilding } from '../components/ontologies/build/buildText';
import { isDeletionRunning } from '../components/ontologies/deletion/deletionText';
import { hasErrorStatus } from '../services/errorCodes';
import { useOntologyBuildPolling } from './useOntologyBuildPolling';
import { BENCHMARKS_POLL_MS, isSuiteInstalled, type Part } from './useBenchmarksOverview';

/** The suite page lists this many of the suite's newest benchmarks. */
export const SUITE_BENCHMARKS_PAGE_SIZE = 50;

export interface BenchmarkSuiteData {
  suite: Part<BenchmarkSuiteDetail>;
  /** `data: null`: not installed (nothing to compare). */
  changes: Part<BenchmarkSuiteChanges | null>;
  benchmarks: Part<BenchmarkListItem[]>;
  /** Counts of the semantic model and the ontology; null when unavailable (they are extras). */
  model: SemanticModel | null;
  ontology: Ontology | null;
  /** An operation on the suite is under way (installing, reloading, restoring). */
  busy: boolean;
  /** A benchmark on this suite is queued or running. */
  benchmarkLive: boolean;
  /** Something is under way: the page polls. */
  polling: boolean;
  /** The ontology of the suite is being built. */
  ontologyBuilding: boolean;
  /** Put the ontology a rebuild answered with in place, and follow its build. */
  followOntology: (ontology: Ontology) => void;
  reload: () => Promise<void>;
}

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function useBenchmarkSuite(key: string): BenchmarkSuiteData {
  const [suite, setSuite] = useState<Part<BenchmarkSuiteDetail>>({ data: undefined, error: null });
  const [changes, setChanges] = useState<Part<BenchmarkSuiteChanges | null>>({ data: undefined, error: null });
  const [benchmarks, setBenchmarks] = useState<Part<BenchmarkListItem[]>>({ data: undefined, error: null });
  const [model, setModel] = useState<SemanticModel | null>(null);
  const [ontology, setOntology] = useState<Ontology | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Raised by `followOntology`, so a read that began before it does not undo it. */
  const followed = useRef(0);
  const followOntology = useCallback((next: Ontology) => {
    followed.current += 1;
    setOntology(next);
  }, []);

  const reload = useCallback(async () => {
    const followedBefore = followed.current;
    const [suiteResult, benchmarksResult] = await Promise.allSettled([
      getBenchmarkSuite(key),
      getBenchmarks({ page: 1, pageSize: SUITE_BENCHMARKS_PAGE_SIZE, suiteKey: key }),
    ]);
    if (!mounted.current) return;

    if (benchmarksResult.status === 'fulfilled') {
      // An API that ignores `?suite=` returns every benchmark: keep this suite's.
      setBenchmarks({ data: benchmarksResult.value.items.filter((b) => b.suiteKey === key), error: null });
    } else {
      setBenchmarks((b) => ({ data: b.data, error: message(benchmarksResult.reason, 'Could not load the benchmarks') }));
    }

    if (suiteResult.status === 'rejected') {
      setSuite((s) => ({ data: s.data, error: message(suiteResult.reason, 'Could not load the suite') }));
      return;
    }
    const detail = suiteResult.value;
    setSuite({ data: detail, error: null });

    // Changes exist once the semantic model does (also while reloading, restoring or after a failure).
    const installed = isSuiteInstalled(detail) || detail.semantics !== null;
    const modelId = detail.layers.semanticModel.id;
    const ontologyId = detail.layers.ontology.id;
    const [changesResult, modelResult, ontologyResult] = await Promise.allSettled([
      installed ? getBenchmarkSuiteChanges(key) : Promise.resolve(null),
      modelId ? getSemanticModel(modelId) : Promise.resolve(null),
      ontologyId ? getOntology(ontologyId) : Promise.resolve(null),
    ]);
    if (!mounted.current) return;
    if (changesResult.status === 'fulfilled') setChanges({ data: changesResult.value, error: null });
    else setChanges((c) => ({ data: c.data, error: message(changesResult.reason, 'Could not load the changes from factory') }));
    setModel(modelResult.status === 'fulfilled' ? modelResult.value : null);
    if (followed.current !== followedBefore) return;
    // A failed read does not end the following of a build.
    setOntology((prev) => (ontologyResult.status === 'fulfilled' ? ontologyResult.value : prev && isOntologyBuilding(prev) ? prev : null));
  }, [key]);

  useEffect(() => {
    setSuite({ data: undefined, error: null });
    setChanges({ data: undefined, error: null });
    setBenchmarks({ data: undefined, error: null });
    void reload();
  }, [reload]);

  const busy = suite.data ? SUITE_BUSY_STATES.includes(suite.data.state) : false;
  const benchmarkLive = (benchmarks.data ?? []).some((b) => isBenchmarkLive(b.status));
  const polling = busy || benchmarkLive;

  useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => void reload(), BENCHMARKS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [polling, reload]);

  const ontologyBuilding = ontology !== null && isOntologyBuilding(ontology);
  // Deleted from the Ontologies page: followed until it is gone, when the suite is read again (#751).
  const ontologyDeletionRuns = ontology !== null && isDeletionRunning(ontology);
  useOntologyBuildPolling((ontologyBuilding || ontologyDeletionRuns) && !polling, async () => {
    if (!ontology) return;
    let next: Ontology;
    try {
      next = await getOntology(ontology.id);
    } catch (err) {
      if (ontologyDeletionRuns && hasErrorStatus(err, 404)) await reload();
      return;
    }
    if (!mounted.current) return;
    setOntology((prev) => (prev?.id === next.id ? next : prev));
    if (!isOntologyBuilding(next) && !isDeletionRunning(next)) await reload();
  });

  return { suite, changes, benchmarks, model, ontology, busy, benchmarkLive, polling, ontologyBuilding, followOntology, reload };
}
