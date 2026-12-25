// Public packs (BM.21, #258; docs/specs/BENCHMARKS.md §4.6): downloadable
// benchmark packs such as BIRD Mini-Dev. Shapes of `GET /api/benchmarks/public-packs`.
import type { JobProgressView } from './jobProgress';

export interface PublicPackLicence {
  /** SPDX-style name, e.g. `CC-BY-SA-4.0`. */
  name: string;
  url: string;
  note: string;
}

export interface PublicPackSource {
  publisher: string;
  homepage: string;
  licence: PublicPackLicence;
  /** Date (YYYY-MM-DD) the location, licence, sizes and checksums were checked. */
  verifiedOn: string;
}

export interface PublicPackArtifact {
  id: string;
  fileName: string;
  description: string;
  url: string;
  host: string;
  sizeBytes: number;
  sha256: string | null;
  checksum: { known: boolean; source: 'pinned' | 'override' | null; envVar: string };
  downloaded: boolean;
}

export interface PublicPackSuppliedFile {
  fileName: string;
  description: string;
  howToObtain: string;
  present: boolean;
  path: string;
}

export type PublicPackState = 'not_installed' | 'installing' | 'uninstalling' | 'ready' | 'failed';

export interface PublicPack {
  key: string;
  version: string;
  title: string;
  description: string;
  source: PublicPackSource;
  artifacts: PublicPackArtifact[];
  /** Sum of the artifact sizes. */
  downloadBytes: number;
  suppliedFiles: PublicPackSuppliedFile[];
  folder: string;
  gradingRule: { name: string; title: string; description: string };
  hints: { available: boolean; description: string };
  sampling: { defaultSize: number; strata: string } | null;
  expected: { questions: number; usableQuestions: number; databases: number; tables: number };
  databaseName: string;
  /** Why an install cannot start yet (unknown checksum, missing supplied file). */
  blockers: string[];
  state: PublicPackState;
  /** The steps of the latest install or uninstall (#829); null when none was recorded. */
  progress: JobProgressView | null;
  install: {
    status: string;
    errorMessage: string | null;
    adminSql: string | null;
    installedAt: string | null;
  } | null;
  installed: {
    questions: number;
    sourceQuestions: number;
    sampleSize: number | null;
    excluded: number;
    tables: number;
  } | null;
}

export interface InstallPublicPackBody {
  /** The administrator saw the source, the licence and the size. */
  acknowledgeSourceAndLicence: true;
  /** A stratified sample size; null installs every usable question. */
  sampleSize?: number | null;
}

export interface InstallPublicPackResponse {
  key: string;
  status: string;
  started: boolean;
  sampleSize?: number | null;
  progress: JobProgressView | null;
}

/** `DELETE /api/benchmarks/public-packs/:key` (202). */
export interface UninstallPublicPackResponse {
  key: string;
  status: string;
  started: boolean;
  deleteFiles: boolean;
  progress: JobProgressView | null;
}
