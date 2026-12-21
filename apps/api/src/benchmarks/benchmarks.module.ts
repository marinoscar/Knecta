import { Module } from '@nestjs/common';

/**
 * Benchmarks (epic #237, docs/specs/BENCHMARKS.md). Empty on purpose: the
 * tables, permissions and settings land first (BM.4); services, jobs and
 * endpoints are added by later issues of the epic.
 */
@Module({})
export class BenchmarksModule {}
