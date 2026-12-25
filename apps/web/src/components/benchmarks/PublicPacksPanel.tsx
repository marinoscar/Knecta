// Loads the public packs for the Benchmarks page and starts an install once
// the administrator confirmed source, licence and size (BM.21, #258). Polls
// every 5 s while a pack is installing or uninstalling; one that is ready also
// appears in the suites above (`onInstalled` reloads them).
import { useCallback, useEffect, useRef, useState } from 'react';

import { getPublicPacks, installPublicPack, uninstallPublicPack } from '../../services/benchmark-public-packs';
import type { PublicPack, PublicPackState } from '../../types/benchmark-public-packs';
import { BENCHMARKS_POLL_MS } from '../../hooks/useBenchmarksOverview';
import { usePolling } from '../../hooks/usePolling';
import { CATCHES_UP, ConnectionNotice, ErrorBanner, ListSkeleton } from '../../ui';
import { PublicPacksSection } from './PublicPacksSection';

const isBusy = (state: PublicPackState | undefined) => state === 'installing' || state === 'uninstalling';

export interface PublicPacksPanelProps {
  /** `benchmarks:run`: try an uninstall again. */
  canRun: boolean;
  /** `ontologies:write` too. */
  canInstall: boolean;
  succeed: (message: string) => void;
  fail: (error: unknown, fallback: string) => void;
  /** Called when a pack finished installing or uninstalling, so the suites list can refresh. */
  onInstalled?: () => void;
}

export function PublicPacksPanel({ canRun, canInstall, succeed, fail, onInstalled }: PublicPacksPanelProps) {
  const [packs, setPacks] = useState<PublicPack[] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const installedRef = useRef(onInstalled);
  installedRef.current = onInstalled;
  const previousRef = useRef<PublicPack[] | undefined>(undefined);

  /** With `silent`, a failure keeps what is on screen and rejects. */
  const load = useCallback(async (silent = false) => {
    try {
      const next = await getPublicPacks();
      const finished = previousRef.current?.some((p) => isBusy(p.state) && !isBusy(next.find((n) => n.key === p.key)?.state));
      previousRef.current = next;
      setPacks(next);
      if (finished) installedRef.current?.();
      setError(null);
    } catch (err) {
      if (silent) throw err;
      setError(err instanceof Error && err.message ? err.message : 'Could not load the public packs');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const live = packs?.some((p) => isBusy(p.state)) ?? false;
  const { failing } = usePolling(() => load(true), { active: live, intervalMs: BENCHMARKS_POLL_MS });

  const start = async (key: string, run: () => Promise<unknown>, started: string, failed: string) => {
    setInstalling(key);
    try {
      await run();
      succeed(started);
      await load();
    } catch (err) {
      fail(err, failed);
    } finally {
      setInstalling(null);
    }
  };

  if (packs === undefined) return error ? <ErrorBanner error={error} onRetry={() => void load()} /> : <ListSkeleton rows={1} />;
  return (
    <>
      {failing && <ConnectionNotice>This does not stop the {packs?.some((p) => p.state === 'installing') ? 'install' : 'uninstall'}. {CATCHES_UP}</ConnectionNotice>}
      <ErrorBanner error={error} onRetry={() => void load()} />
      <PublicPacksSection
        packs={packs}
        canRun={canRun}
        canInstall={canInstall}
        installing={installing}
        onInstall={(key, size) => void start(key, () => installPublicPack(key, size), 'Download and install started', 'Could not start the download')}
        onRetryUninstall={(key) => void start(key, () => uninstallPublicPack(key), 'Uninstall started', 'Could not start the uninstall')}
      />
    </>
  );
}
