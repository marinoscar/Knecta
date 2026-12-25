// Loads the public packs for the Benchmarks page and starts an install once
// the administrator confirmed source, licence and size (BM.21, #258). Polls
// every 5 s while a pack is installing; once one is ready it also appears in
// the suites above (`onInstalled` reloads them).
import { useCallback, useEffect, useRef, useState } from 'react';

import { getPublicPacks, installPublicPack } from '../../services/benchmark-public-packs';
import type { PublicPack } from '../../types/benchmark-public-packs';
import { BENCHMARKS_POLL_MS } from '../../hooks/useBenchmarksOverview';
import { usePolling } from '../../hooks/usePolling';
import { CATCHES_UP, ConnectionNotice, ErrorBanner, ListSkeleton } from '../../ui';
import { PublicPacksSection } from './PublicPacksSection';

export interface PublicPacksPanelProps {
  canInstall: boolean;
  succeed: (message: string) => void;
  fail: (error: unknown, fallback: string) => void;
  /** Called when a pack finished installing, so the suites list can refresh. */
  onInstalled?: () => void;
}

export function PublicPacksPanel({ canInstall, succeed, fail, onInstalled }: PublicPacksPanelProps) {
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
      const finished = previousRef.current?.some((p) => p.state === 'installing' && next.find((n) => n.key === p.key)?.state === 'ready');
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

  const live = packs?.some((p) => p.state === 'installing' || p.state === 'uninstalling') ?? false;
  const { failing } = usePolling(() => load(true), { active: live, intervalMs: BENCHMARKS_POLL_MS });

  const install = async (key: string, sampleSize: number | null) => {
    setInstalling(key);
    try {
      await installPublicPack(key, sampleSize);
      succeed('Download and install started');
      await load();
    } catch (err) {
      fail(err, 'Could not start the download');
    } finally {
      setInstalling(null);
    }
  };

  if (packs === undefined) return error ? <ErrorBanner error={error} onRetry={() => void load()} /> : <ListSkeleton rows={1} />;
  return (
    <>
      {failing && <ConnectionNotice>This does not stop the install. {CATCHES_UP}</ConnectionNotice>}
      <ErrorBanner error={error} onRetry={() => void load()} />
      <PublicPacksSection packs={packs} canInstall={canInstall} installing={installing} onInstall={(key, size) => void install(key, size)} />
    </>
  );
}
