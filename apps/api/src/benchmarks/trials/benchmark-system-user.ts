/**
 * The benchmark system user (BM.8, #245; docs/specs/BENCHMARKS.md §8.1).
 *
 * Owns every chat the benchmark runner creates. It has no identity, no role
 * and no saved Data Agent preferences, and is inactive, so nobody can sign
 * in as it; services the runner calls do not need a role.
 */
import type { PrismaService } from '../../prisma/prisma.service';

export const BENCHMARK_SYSTEM_USER_EMAIL = 'benchmark@knecta.local';

/** Id of the benchmark system user; created on first use. */
export async function ensureBenchmarkSystemUser(prisma: Pick<PrismaService, 'user'>): Promise<string> {
  const user = await prisma.user.upsert({
    where: { email: BENCHMARK_SYSTEM_USER_EMAIL },
    update: {},
    create: {
      email: BENCHMARK_SYSTEM_USER_EMAIL,
      displayName: 'Benchmark runner',
      isActive: false,
    },
    select: { id: true },
  });
  return user.id;
}
