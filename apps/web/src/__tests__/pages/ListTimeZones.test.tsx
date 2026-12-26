/**
 * The lists of times of the screens converted in TZ.5 (#1155): a fixed clock and
 * a display zone other than the machine's. NOW is Dec 27, 07:00 in Auckland and
 * still Dec 26 in UTC, so a screen that used the machine's zone fails here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render as baseRender } from '../utils/test-utils';
import { ConfirmProvider, setPreferredTimeZone } from '../../ui';
import ConnectionsPage from '../../pages/ConnectionsPage';
import DataImportsPage from '../../pages/DataImportsPage';
import OntologiesPage from '../../pages/OntologiesPage';
import SemanticModelsPage from '../../pages/SemanticModelsPage';
import { RunReportTab } from '../../components/semantic-models/runs/RunReportTab';
import { RunStatusLine } from '../../components/semantic-models/runs/RunStatusLine';
import { run } from '../../components/semantic-models/runs/__tests__/fixtures';
import type { RunProgress } from '../../services/semanticModelRunProgress';

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: () => true,
    hasAnyPermission: () => true,
    hasAllPermissions: () => true,
    hasRole: () => true,
    hasAnyRole: () => true,
    isAdmin: true,
    permissions: new Set<string>(),
    roles: new Set<string>(),
  }),
}));

const NOW = new Date('2026-12-26T18:00:00Z');
/** Dec 26, 22:30 in Auckland: yesterday there, "8 h ago" on a UTC screen. */
const AT = '2026-12-26T09:30:00Z';
const SHOWN = 'yesterday 22:30';

beforeEach(() => {
  // Only the date is fixed: requests and waits keep their real timers.
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  setPreferredTimeZone('Pacific/Auckland');
});
afterEach(() => {
  // Unmounted first, so no mounted time follows the zone back outside act().
  cleanup();
  setPreferredTimeZone(null);
  vi.useRealTimers();
});

const render = (ui: React.ReactElement) => baseRender(<ConfirmProvider>{ui}</ConfirmProvider>);
const list = (path: string, items: unknown[]) =>
  http.get(path, () => HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 } }));

/** The `<time>` of the list, with the instant it stands for. */
async function expectTime(text: string | RegExp = SHOWN, instant = AT) {
  const time = await screen.findByText(text);
  expect(time.closest('time')).toHaveAttribute('datetime', new Date(instant).toISOString());
}

describe('lists show their times in the display zone', () => {
  it('connections: last tested', async () => {
    server.use(
      list('*/api/connections', [
        { id: 'c-1', name: 'Ventas', description: null, dbType: 'postgresql', host: 'db', port: 5432, databaseName: 'erp', username: 'u', hasCredential: true, useSsl: false, options: null, lastTestedAt: AT, lastTestResult: true, lastTestMessage: null, capabilities: { discovery: true }, createdAt: AT, updatedAt: AT },
      ]),
    );
    render(<ConnectionsPage />);
    await expectTime();
  });

  it('data imports: created', async () => {
    server.use(
      list('*/api/data-imports', [
        { id: 'i-1', name: 'Sales', sourceFileName: 'sales.csv', sourceFileType: 'csv', sourceFileSizeBytes: 10, sourceStoragePath: '/s.csv', status: 'ready', config: null, parseResult: null, outputTables: null, plannedTables: null, totalRowCount: 1, totalSizeBytes: 1, errorMessage: null, createdByUserId: 'u', createdAt: AT, updatedAt: AT },
      ]),
    );
    render(<DataImportsPage />);
    await expectTime();
  });

  it('ontologies: created', async () => {
    server.use(
      list('*/api/ontologies', [
        { id: 'o-1', name: 'Sales ontology', description: null, semanticModelId: 'sm-1', status: 'ready', nodeCount: 1, relationshipCount: 0, errorMessage: null, createdByUserId: null, dataAgentEnabled: true, createdAt: AT, updatedAt: AT, build: null, deletion: null },
      ]),
    );
    render(<OntologiesPage />);
    await expectTime();
  });

  it('semantic models: updated, then the runs: created', async () => {
    const created = '2026-12-20T15:14:00Z';
    server.use(
      list('*/api/semantic-models', [
        { id: 'm-1', name: 'Ventas', description: null, connectionId: 'c-1', databaseName: 'erp', status: 'ready', model: null, modelVersion: 1, tableCount: 1, fieldCount: 1, relationshipCount: 0, metricCount: 0, createdByUserId: 'u', createdAt: created, updatedAt: AT },
      ]),
      list('*/api/semantic-models/runs', [run({ createdAt: created })]),
    );
    const user = userEvent.setup();
    render(<SemanticModelsPage />);
    await expectTime();
    await user.click(screen.getByRole('tab', { name: 'Runs' }));
    // Dec 21, 04:14 in Auckland; the UTC day is the 20th.
    await expectTime('Dec 21, 04:14', created);
  });

  it('the run selector of the Run report', async () => {
    const at = { startedAt: AT, createdAt: AT };
    server.use(http.get('*/api/semantic-models/model-1/runs', () => HttpResponse.json({ data: [run(at), run({ ...at, id: 'run-0', startedAt: '2026-12-20T15:14:00Z' })] })));
    baseRender(<RunReportTab model={{ id: 'model-1', specVersion: '0.1.1', specValid: true, sources: [] }} canWrite={false} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('combobox', { name: 'Run' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent!.split(' · ')[0])).toEqual(['Dec 26, 2026, 22:30', 'Dec 21, 2026, 04:14']);
  });
});

describe('RunStatusLine near midnight', () => {
  it('gives the day of a time before midnight of the display zone, and the clock alone after it', () => {
    // 00:05 on Dec 27 in Auckland; both times are on Dec 26 in UTC.
    vi.setSystemTime(new Date('2026-12-26T11:05:00Z'));
    const progress = { status: 'completed', startedBy: null, startedAt: '2026-12-26T10:50:00Z', finishedAt: '2026-12-26T11:02:00Z' } as RunProgress;
    baseRender(<RunStatusLine progress={progress} />);
    expect(screen.getByText(/^Started at/)).toHaveTextContent('Started at Dec 26, 2026, 23:50 · finished at 00:02');
  });
});
