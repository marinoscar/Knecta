// Public packs (BM.21, #258): the UI states the source, the licence and the
// size before anything is downloaded, and nothing is requested until the
// administrator confirms "Download and install".
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { DownloadDialog, PublicPacksSection, formatDownloadSize } from '../../../components/benchmarks/PublicPacksSection';
import type { PublicPack } from '../../../types/benchmark-public-packs';

function packOf(overrides: Partial<PublicPack> = {}): PublicPack {
  return {
    key: 'bird-minidev',
    version: '2024-06-20',
    title: 'BIRD Mini-Dev (PostgreSQL)',
    description: '500 text-to-SQL questions over 11 databases.',
    source: {
      publisher: 'BIRD team (HKU and Alibaba)',
      homepage: 'https://github.com/bird-bench/mini_dev',
      licence: { name: 'CC-BY-SA-4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/', note: 'Share-alike; Knecta does not ship the data.' },
      verifiedOn: '2026-12-21',
    },
    artifacts: [
      {
        id: 'archive',
        fileName: 'minidev.zip',
        description: 'Questions, descriptions and the PostgreSQL dump',
        url: 'https://bird-bench.oss-cn-beijing.aliyuncs.com/minidev.zip',
        host: 'bird-bench.oss-cn-beijing.aliyuncs.com',
        sizeBytes: 800943648,
        sha256: 'cc48ba16838204e4e214512030cb572eeb5f7bcdd999bae4b9b6ff12ec13b92f',
        checksum: { known: true, source: 'pinned', envVar: 'BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE' },
        downloaded: false,
      },
    ],
    downloadBytes: 800943648,
    suppliedFiles: [],
    folder: '/data/benchmark-packs/bird-minidev',
    gradingRule: { name: 'bird_ex', title: 'BIRD execution accuracy', description: 'Set of rows, exact values.' },
    hints: { available: true, description: 'BIRD evidence' },
    sampling: { defaultSize: 150, strata: 'difficulty' },
    expected: { questions: 500, usableQuestions: 500, databases: 11, tables: 75 },
    databaseName: 'knecta_benchmark_bird',
    blockers: [],
    state: 'not_installed',
    install: null,
    installed: null,
    ...overrides,
  };
}

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe('formatDownloadSize', () => {
  it('uses decimal units', () => {
    expect(formatDownloadSize(800943648)).toBe('801 MB');
    expect(formatDownloadSize(177458)).toBe('177 kB');
    expect(formatDownloadSize(1_500_000_000)).toBe('1.5 GB');
  });
});

describe.each([1440, 390])('PublicPacksSection at %i px', (width) => {
  it('lists the pack with its publisher, licence and size', () => {
    restore = mockViewportWidth(width);
    render(<PublicPacksSection packs={[packOf()]} canInstall installing={null} onInstall={vi.fn()} />);
    const card = screen.getByRole('listitem', { name: 'BIRD Mini-Dev (PostgreSQL)' });
    expect(within(card).getByText(/BIRD team \(HKU and Alibaba\) · CC-BY-SA-4\.0 · 801 MB/)).toBeInTheDocument();
    expect(within(card).getByText('Not downloaded')).toBeInTheDocument();
  });

  it('states source, licence and size before download, and installs only on confirm', async () => {
    restore = mockViewportWidth(width);
    const onInstall = vi.fn();
    const user = userEvent.setup();
    render(<PublicPacksSection packs={[packOf()]} canInstall installing={null} onInstall={onInstall} />);

    await user.click(screen.getByRole('button', { name: 'Download and install BIRD Mini-Dev (PostgreSQL)' }));
    expect(onInstall).not.toHaveBeenCalled();

    const dialog = screen.getByRole('dialog', { name: 'Download BIRD Mini-Dev (PostgreSQL)?' });
    expect(within(dialog).getByText('Source')).toBeInTheDocument();
    expect(within(dialog).getByText(/BIRD team \(HKU and Alibaba\)/)).toBeInTheDocument();
    expect(within(dialog).getByText(/bird-bench\.oss-cn-beijing\.aliyuncs\.com/)).toBeInTheDocument();
    expect(within(dialog).getByText('Licence')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'CC-BY-SA-4.0' })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by-sa/4.0/');
    expect(within(dialog).getByText(/Share-alike; Knecta does not ship the data\./)).toBeInTheDocument();
    expect(within(dialog).getByText('Download size')).toBeInTheDocument();
    expect(within(dialog).getByText('801 MB in 1 file')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Download and install' }));
    expect(onInstall).toHaveBeenCalledWith('bird-minidev', 150);
  });

  it('installs every question when the administrator picks all', async () => {
    restore = mockViewportWidth(width);
    const onInstall = vi.fn();
    const user = userEvent.setup();
    render(<PublicPacksSection packs={[packOf()]} canInstall installing={null} onInstall={onInstall} />);
    await user.click(screen.getByRole('button', { name: 'Download and install BIRD Mini-Dev (PostgreSQL)' }));
    await user.click(screen.getByRole('radio', { name: 'All 500 questions' }));
    await user.click(screen.getByRole('button', { name: 'Download and install' }));
    expect(onInstall).toHaveBeenCalledWith('bird-minidev', null);
  });

  it('cancel downloads nothing', async () => {
    restore = mockViewportWidth(width);
    const onInstall = vi.fn();
    const user = userEvent.setup();
    render(<PublicPacksSection packs={[packOf()]} canInstall installing={null} onInstall={onInstall} />);
    await user.click(screen.getByRole('button', { name: 'Download and install BIRD Mini-Dev (PostgreSQL)' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onInstall).not.toHaveBeenCalled();
  });

  it('shows the blockers and disables the download while a checksum or a supplied file is missing', async () => {
    restore = mockViewportWidth(width);
    const user = userEvent.setup();
    const blocker = 'livesqlbench-gt.jsonl is missing: request it from the publisher';
    const onInstall = vi.fn();
    render(<PublicPacksSection packs={[packOf({ blockers: [blocker] })]} canInstall installing={null} onInstall={onInstall} />);
    // The card states the blocker, and its button is disabled and described by it (spec §4.6, #303).
    const card = screen.getByRole('listitem', { name: 'BIRD Mini-Dev (PostgreSQL)' });
    expect(within(card).getByText('Cannot be installed yet:')).toBeInTheDocument();
    expect(within(card).getByText(blocker)).toBeInTheDocument();
    const button = within(card).getByRole('button', { name: 'Download and install BIRD Mini-Dev (PostgreSQL)' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(new RegExp(blocker));
    await user.click(button).catch(() => undefined);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onInstall).not.toHaveBeenCalled();
  });

  it('the dialog of a blocked pack shows the blocker and disables Download and install', () => {
    restore = mockViewportWidth(width);
    const blocker = 'livesqlbench-gt.jsonl is missing: request it from the publisher';
    render(<DownloadDialog pack={packOf({ blockers: [blocker] })} onCancel={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(blocker);
    expect(screen.getByRole('button', { name: 'Download and install' })).toBeDisabled();
  });

  it('a failed install offers Retry, named by its visible words and the pack', () => {
    restore = mockViewportWidth(width);
    render(<PublicPacksSection packs={[packOf({ state: 'failed' })]} canInstall installing={null} onInstall={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Retry download and install BIRD Mini-Dev (PostgreSQL)' })).toBeEnabled();
  });

  it('offers no download without the permission', () => {
    restore = mockViewportWidth(width);
    render(<PublicPacksSection packs={[packOf()]} canInstall={false} installing={null} onInstall={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Download and install/ })).not.toBeInTheDocument();
  });
});
