// Which commit of the source code this web bundle was built from. The git
// commit is the version: there is no product or semantic version.
// The values are build-time constants (buildDefines.ts); any may be null.

export interface BuildInfo {
  /** The full commit sha, or null when the build did not record one. */
  commit: string | null;
  /** The first 7 characters of the commit. */
  commitShort: string | null;
  /** The branch the build came from. */
  ref: string | null;
  /** When the bundle was built (ISO 8601). */
  builtAt: string | null;
}

const SHA = /^[0-9a-f]{7,40}$/i;

function read(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** The facts as a value, so tests can build one from any input. */
export function makeBuildInfo(commit: unknown, ref: unknown, builtAt: unknown): BuildInfo {
  const raw = read(commit);
  const sha = raw && SHA.test(raw) ? raw.toLowerCase() : null;
  return { commit: sha, commitShort: sha ? sha.slice(0, 7) : null, ref: read(ref), builtAt: read(builtAt) };
}

export const buildInfo: BuildInfo = makeBuildInfo(
  typeof __KNECTA_COMMIT__ === 'undefined' ? null : __KNECTA_COMMIT__,
  typeof __KNECTA_REF__ === 'undefined' ? null : __KNECTA_REF__,
  typeof __KNECTA_BUILT_AT__ === 'undefined' ? null : __KNECTA_BUILT_AT__,
);

/** The public repository, for commit links. */
export const REPOSITORY_URL = 'https://github.com/marinoscar/Knecta';

/** The address of a commit in the repository, or null for an unknown or malformed sha. */
export function commitUrl(sha: string | null | undefined): string | null {
  return sha && SHA.test(sha) ? `${REPOSITORY_URL}/commit/${sha}` : null;
}
