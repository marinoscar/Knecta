// The build-time facts of the web bundle: which commit of the source code it
// was built from, on which branch, and when. The git commit is the version:
// there is no product or semantic version anywhere.
//
// Sources, in order: the environment (`VITE_GIT_SHA`, `VITE_GIT_REF`,
// `VITE_BUILD_TIME`, passed by the Docker build), then git itself for a local
// build (the Docker build context has no `.git`), then null.
// Shared by vite.config.ts and vitest.config.ts.
import { execSync } from 'node:child_process';

const SHA = /^[0-9a-f]{7,40}$/i;

function git(args: string): string | null {
  try {
    const out = execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return out || null;
  } catch {
    return null;
  }
}

function clean(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** A commit sha (7 to 40 hex characters, lower-cased), or null. */
export function validSha(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && SHA.test(trimmed) ? trimmed.toLowerCase() : null;
}

/** An ISO timestamp, or null when the value is not a date. */
function validTime(value: string | null): string | null {
  if (!value) return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

export interface WebBuildFacts {
  commit: string | null;
  ref: string | null;
  builtAt: string | null;
}

export function webBuildFacts(env: NodeJS.ProcessEnv = process.env): WebBuildFacts {
  const commit = validSha(clean(env.VITE_GIT_SHA) ?? git('rev-parse HEAD'));
  const rawRef = clean(env.VITE_GIT_REF) ?? git('rev-parse --abbrev-ref HEAD');
  // A detached checkout reports "HEAD", which names no branch.
  const ref = rawRef && rawRef !== 'HEAD' ? rawRef : null;
  const builtAt = validTime(clean(env.VITE_BUILD_TIME)) ?? new Date().toISOString();
  return { commit, ref, builtAt };
}

/** The `define` block: each constant is a JSON literal (a string or null). */
export function buildInfoDefine(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const facts = webBuildFacts(env);
  return {
    __KNECTA_COMMIT__: JSON.stringify(facts.commit),
    __KNECTA_REF__: JSON.stringify(facts.ref),
    __KNECTA_BUILT_AT__: JSON.stringify(facts.builtAt),
  };
}
