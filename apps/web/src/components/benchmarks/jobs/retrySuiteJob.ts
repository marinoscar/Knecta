// "Try again" on a suite (#829): the same operation again, whatever failed.
import { installBenchmarkSuite, reloadBenchmarkSuiteData, restoreBenchmarkSuite, uninstallBenchmarkSuite } from '../../../services/benchmarks';
import { uninstallPublicPack } from '../../../services/benchmark-public-packs';
import type { BenchmarkSuite } from '../../../types/benchmarks';
import { jobOfState } from './benchmarkJobText';

export interface SuiteRetry {
  /** "install": what is tried again, in a word. */
  noun: string;
  /** Said when it started. */
  started: string;
  run: () => Promise<unknown>;
}

/**
 * How to try the failed operation of a suite again; null when there is nothing
 * to try, or this person may not. An uninstall needs `benchmarks:run`, the
 * others `ontologies:write` too. A failure without a recorded job is an install,
 * and a pack is installed again from its row, where the licence is shown.
 */
export function suiteRetry(suite: Pick<BenchmarkSuite, 'key' | 'state' | 'progress'>, can: { run: boolean; writeOntology: boolean }): SuiteRetry | null {
  const { key, state } = suite;
  if (state !== 'failed' || !can.run) return null;
  const job = jobOfState(suite.progress, state);
  if (job && !job.canRetry) return null;
  switch (job?.kind) {
    case 'uninstall':
      return { noun: 'uninstall', started: 'Uninstall started', run: () => uninstallBenchmarkSuite(key) };
    case 'pack_uninstall':
      return { noun: 'uninstall', started: 'Uninstall started', run: () => uninstallPublicPack(key) };
    case 'pack_install':
      return null;
  }
  if (!can.writeOntology) return null;
  switch (job?.kind) {
    case 'reload_data':
      return { noun: 'reload', started: 'Data reload started', run: () => reloadBenchmarkSuiteData(key) };
    case 'restore': {
      // The step is there only when the restore was asked to remove the generated semantics too
      const removeGenerated = job.steps.some((step) => step.key === 'delete_generated');
      return { noun: 'restore', started: 'Restore started', run: () => restoreBenchmarkSuite(key, { removeGenerated }) };
    }
    default:
      return { noun: 'install', started: 'Install started', run: () => installBenchmarkSuite(key) };
  }
}
