/**
 * Work that runs in the background is followed with `usePolling` only (#814).
 * A `setInterval` in the web app is one of the files below, each with why.
 */
import { describe, it, expect } from 'vitest';

const ALLOWED: Record<string, string> = {
  'components/ontologies/build/OntologyBuildCard.tsx': 'clock: elapsed time of every job card',
  'components/device-activation/DeviceInfoCard.tsx': 'clock: time left on a device code',
  'components/data-agent/AgentProgressFeed.tsx': 'clock: elapsed time of an answer',
  'hooks/useElapsedTimer.ts': 'clock: elapsed time',
<<<<<<< HEAD
  'components/ai-usage/AiBudgetNotice.tsx': 'clock: time left until the daily AI budget starts again',
=======
  'components/ai-usage/AiBudgetNotice.tsx': 'clock: time left until the daily cap starts again',
  'pages/settings/AiUsageSettingsPage.tsx': 'clock: time left until the daily cap starts again, and the UTC day',
>>>>>>> epic/984/issue/997-my-ai-usage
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
