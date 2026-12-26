/**
 * Download and checksum of public pack files (BM.21, #258;
 * docs/specs/BENCHMARKS.md §4.6).
 *
 * - Runs only from an administrator's install request; nothing downloads at
 *   build or start time.
 * - The expected SHA-256 must be known before the download starts: pinned
 *   per pack version in the catalogue, or set by the administrator in
 *   `BENCHMARK_PACK_SHA256_<PACK>_<ARTIFACT>` after checking it with the
 *   publisher. Unknown → `ChecksumUnknownError`, nothing is fetched.
 * - The download itself is `common/managed-database/verified-download.ts`; a
 *   mismatch aborts the install.
 */
import type { PublicPackAdapter, PublicPackArtifact } from './public-pack.types';

export * from '../../common/managed-database/verified-download';

export class ChecksumUnknownError extends Error {
  constructor(
    readonly packKey: string,
    readonly artifactId: string,
    readonly envVar: string,
  ) {
    super(
      `No SHA-256 is known for ${artifactId} of public pack ${packKey}: nothing was downloaded. ` +
        `Check the file with its publisher and set ${envVar} to its SHA-256 (64 hex characters), then retry.`,
    );
    this.name = 'ChecksumUnknownError';
  }
}

const SHA256 = /^[0-9a-f]{64}$/;

/** `BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE` for pack `bird-minidev`, artifact `archive`. */
export function checksumEnvVar(packKey: string, artifactId: string): string {
  return `BENCHMARK_PACK_SHA256_${`${packKey}_${artifactId}`.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}

/** The checksum to verify: the override when set, else the pinned one; throws when neither is known. */
export function expectedChecksum(
  pack: Pick<PublicPackAdapter, 'key'>,
  artifact: Pick<PublicPackArtifact, 'id' | 'sha256'>,
  env: NodeJS.ProcessEnv = process.env,
): { sha256: string; source: 'pinned' | 'override' } {
  const envVar = checksumEnvVar(pack.key, artifact.id);
  const override = env[envVar]?.trim().toLowerCase();
  if (override) {
    if (!SHA256.test(override)) throw new Error(`${envVar} must be a SHA-256 of 64 hex characters`);
    return { sha256: override, source: 'override' };
  }
  if (artifact.sha256 && SHA256.test(artifact.sha256)) return { sha256: artifact.sha256, source: 'pinned' };
  throw new ChecksumUnknownError(pack.key, artifact.id, envVar);
}
