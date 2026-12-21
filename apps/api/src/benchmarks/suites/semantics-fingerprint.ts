import { createHash } from 'crypto';

/**
 * The semantics a benchmark or a component-check run measured
 * (docs/specs/BENCHMARKS.md §8.4 "Settings snapshot", §12): a SHA-256 of the
 * suite key and version, the current semantic-model hash, the current
 * verified-examples hash and the data fingerprint of the installed suite.
 *
 * The runner (`runner/benchmarks.service.ts`) and the component checks
 * (`checks/component-checks.service.ts`) both call this, so a benchmark and a
 * check run on the same semantics carry the same value.
 */
export interface SemanticsFingerprintInput {
  suiteKey: string;
  /** The pack version (a number in the manifest, a string in the tables): hashed as a string. */
  suiteVersion: string | number;
  /** `hashSemanticModel` of the suite's current semantic model. */
  modelHash: string;
  /** `hashVerifiedExamples` of the ontology's current verified queries. */
  examplesHash: string;
  /** `benchmark_suite_installs.data_fingerprint`; null when not recorded. */
  dataFingerprint: string | null | undefined;
  /**
   * The generated variant (§4.3) when any arm runs on it: its model hash and
   * cache key. Absent for gold-only benchmarks, so their value is unchanged.
   */
  generated?: { modelHash: string; cacheKey: string } | null;
}

export function computeSemanticsFingerprint(input: SemanticsFingerprintInput): string {
  const text = JSON.stringify({
    suite: input.suiteKey,
    version: String(input.suiteVersion),
    model: input.modelHash,
    examples: input.examplesHash,
    data: input.dataFingerprint ?? null,
    ...(input.generated
      ? { generated: input.generated.modelHash, generatedCacheKey: input.generated.cacheKey }
      : {}),
  });
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}
