/**
 * Work that runs in the background is followed with `usePolling` only (#814).
 * A `setInterval` in the web app is one of the files below, each with why.
 */
import { describe, it, expect } from 'vitest';

const ALLOWED: Record<string, string> = {
  'components/data-imports/ImportProgressView.tsx': 'clock: elapsed time of an import',
  'components/ontologies/build/OntologyBuildCard.tsx': 'clock: elapsed time of a build',
  'components/device-activation/DeviceInfoCard.tsx': 'clock: time left on a device code',
  'components/semantic-models/AgentLog.tsx': 'clock: elapsed time of the agent log',
  'components/semantic-models/runs/RunOverview.tsx': 'clock: elapsed time of a run',
  'components/data-agent/AgentProgressFeed.tsx': 'clock: elapsed time of an answer',
  'hooks/useElapsedTimer.ts': 'clock: elapsed time',
  'components/home/FirstRun.tsx': 'polls every 60 s also while hidden, on purpose, for its browser notification',
};

const sources = import.meta.glob(['../../**/*.{ts,tsx}', '!../../**/__tests__/**', '!../../**/*.{test,spec}.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const withInterval = Object.entries(sources)
  .filter(([, code]) => /\bsetInterval\b/.test(code))
  .map(([path]) => path.replace(/^(\.\.\/)+/, ''));

describe('setInterval in the web app', () => {
  it('reads the sources', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(200);
    expect(Object.keys(sources).some((p) => p.endsWith('hooks/usePolling.ts'))).toBe(true);
  });

  it('is in no file that is not listed: follow background work with usePolling', () => {
    expect(withInterval.filter((path) => !(path in ALLOWED))).toEqual([]);
  });

  it('is still in every listed file: take a file off the list when it no longer has one', () => {
    expect(Object.keys(ALLOWED).filter((path) => !withInterval.includes(path))).toEqual([]);
  });
});
