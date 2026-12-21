/** The public packs an administrator can download (BM.21, #258; docs/specs/BENCHMARKS.md §4.6). */
import type { PublicPackAdapter } from '../public-pack.types';
import { BIRD_MINIDEV_PACK } from './bird-minidev';
import { LIVESQLBENCH_PACK } from './livesqlbench-base-lite';

export const PUBLIC_PACKS: readonly PublicPackAdapter[] = [BIRD_MINIDEV_PACK, LIVESQLBENCH_PACK];
