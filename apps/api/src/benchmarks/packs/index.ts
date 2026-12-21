/** The suite packs built into Knecta (docs/specs/BENCHMARKS.md §4). */
import type { BenchmarkPackManifest } from '../suites/suite.types';
import { KNECTA_FIXTURE_PACK } from './knecta-fixture/pack';

export const BUILT_IN_PACKS: readonly BenchmarkPackManifest[] = [KNECTA_FIXTURE_PACK];
