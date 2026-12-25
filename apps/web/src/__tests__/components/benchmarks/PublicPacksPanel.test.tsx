// The panel follows an install with `usePolling` (#814): a failed poll keeps the
// packs and shows the connection notice, never an error.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import type { PublicPack } from '../../../types/benchmark-public-packs';

vi.mock('../../../services/benchmark-public-packs', () => ({ getPublicPacks: vi.fn(), installPublicPack: vi.fn(), uninstallPublicPack: vi.fn() }));
vi.mock('../../../components/benchmarks/PublicPacksSection', () => ({
  PublicPacksSection: ({ packs }: { packs: PublicPack[] }) => <p>{packs.map((p) => `${p.title}: ${p.state}`).join(', ')}</p>,
}));

import { getPublicPacks } from '../../../services/benchmark-public-packs';
import { PublicPacksPanel } from '../../../components/benchmarks/PublicPacksPanel';
import { BENCHMARKS_POLL_MS } from '../../../hooks/useBenchmarksOverview';

const pack = (state: PublicPack['state']) => ({ key: 'bird', title: 'BIRD', state }) as PublicPack;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('PublicPacksPanel when a poll fails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the packs, shows the notice after 3 failures, and goes on to the end of the install', async () => {
    const onInstalled = vi.fn();
    vi.mocked(getPublicPacks).mockResolvedValueOnce([pack('installing')]).mockRejectedValue(new Error('down'));
    render(<PublicPacksPanel canRun canInstall succeed={vi.fn()} fail={vi.fn()} onInstalled={onInstalled} />);
    await advance(0);

    await advance(BENCHMARKS_POLL_MS);
    await advance(BENCHMARKS_POLL_MS * 2);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await advance(15_000);

    expect(screen.getByText('Connection lost.').closest('[role="status"]')).toHaveTextContent('This does not stop the install.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('down')).not.toBeInTheDocument();
    expect(screen.getByText('BIRD: installing')).toBeInTheDocument();

    vi.mocked(getPublicPacks).mockResolvedValue([pack('ready')]);
    await advance(15_000);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    expect(screen.getByText('BIRD: ready')).toBeInTheDocument();
    expect(onInstalled).toHaveBeenCalledTimes(1);
  });

  it('refreshes the suites when an uninstall ends too (#829)', async () => {
    const onInstalled = vi.fn();
    vi.mocked(getPublicPacks).mockResolvedValueOnce([pack('uninstalling')]).mockResolvedValue([pack('not_installed')]);
    render(<PublicPacksPanel canRun canInstall succeed={vi.fn()} fail={vi.fn()} onInstalled={onInstalled} />);
    await advance(0);
    expect(onInstalled).not.toHaveBeenCalled();
    await advance(BENCHMARKS_POLL_MS);
    expect(onInstalled).toHaveBeenCalledTimes(1);
  });
});
