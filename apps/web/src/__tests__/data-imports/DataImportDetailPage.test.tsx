import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import DataImportDetailPage from '../../pages/DataImportDetailPage';
import { ConfirmProvider } from '../../ui';
import type { DataImport } from '../../types';

// ------------------------------------------------------------------
// Router mocks
// ------------------------------------------------------------------

const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ id: 'import-detail-1' }),
  };
});

// ------------------------------------------------------------------
// Permissions — write + delete granted
// ------------------------------------------------------------------

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (perm: string) =>
      ['data_imports:read', 'data_imports:write', 'data_imports:delete'].includes(perm),
    hasAnyPermission: () => true,
    hasAllPermissions: () => true,
    hasRole: () => false,
    hasAnyRole: () => false,
    isAdmin: false,
    permissions: new Set(['data_imports:read', 'data_imports:write', 'data_imports:delete']),
    roles: new Set<string>(),
  }),
}));

// ------------------------------------------------------------------
// Run hook mock — not relevant for these tests
// ------------------------------------------------------------------

vi.mock('../../hooks/useDataImportRun', async () => {
  // One object: the functions of the hook are the same on every render
  const following = {
    run: null,
    isLive: false,
    connectionLost: false,
    lastSuccessAt: null,
    isStarting: false,
    cancelError: null,
    isCancelling: false,
    start: vi.fn(),
    follow: vi.fn(),
    cancel: vi.fn(),
  };
  return { ...(await vi.importActual('../../hooks/useDataImportRun')), useDataImportRun: () => following };
});

// ------------------------------------------------------------------
// Data builders
// ------------------------------------------------------------------

function buildImport(overrides: Partial<DataImport> = {}): DataImport {
  return {
    id: 'import-detail-1',
    name: 'Sales Import',
    sourceFileName: 'sales.csv',
    sourceFileType: 'csv',
    sourceFileSizeBytes: 1024 * 512,
    sourceStoragePath: '/imports/sales.csv',
    status: 'ready',
    config: null,
    parseResult: null,
    outputTables: null,
    plannedTables: null,
    totalRowCount: 5000,
    totalSizeBytes: 1024 * 256,
    errorMessage: null,
    connectionId: null,
    createdByUserId: 'user-1',
    createdAt: '2026-02-01T10:00:00Z',
    updatedAt: '2026-02-01T10:05:00Z',
    ...overrides,
  };
}

const importWithOutputTables: DataImport = buildImport({
  status: 'ready',
  outputTables: [
    {
      tableName: 'sales_data',
      s3Key: 'data-imports/import-detail-1/tables/run-1/sales_data.parquet',
      rowCount: 5000,
      sizeBytes: 1024 * 300,
      connectionId: 'conn-s3-1',
      columns: [
        { name: 'id', type: 'BIGINT' },
        { name: 'amount', type: 'DECIMAL' },
        { name: 'date', type: 'DATE' },
        { name: 'region', type: 'VARCHAR' },
      ],
    },
  ],
  totalRowCount: 5000,
  totalSizeBytes: 1024 * 256,
});

// The page asks through useConfirm(), which App.tsx provides above the shell.
function renderPage() {
  return render(
    <ConfirmProvider>
      <DataImportDetailPage />
    </ConfirmProvider>,
  );
}

// ------------------------------------------------------------------
// Test suite
// ------------------------------------------------------------------

describe('DataImportDetailPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    server.use(
      http.get('*/api/data-imports/import-detail-1', () =>
        HttpResponse.json({ data: buildImport() }),
      ),
      http.get('*/api/data-imports/import-detail-1/runs', () =>
        HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 20 } }),
      ),
    );
  });

  // ================================================================
  // Loading state
  // ================================================================

  describe('Loading state', () => {
    it('shows a loading skeleton while fetching import details', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', async () => {
          await new Promise((r) => setTimeout(r, 200));
          return HttpResponse.json({ data: buildImport() });
        }),
      );

      renderPage();

      expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();

      await waitFor(() => {
        expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
      });
    });
  });

  // ================================================================
  // A file without a preview
  // ================================================================

  describe('A file that could not be read at upload', () => {
    const failed = { type: 'csv' as const, error: 'Said by the API', errorCode: 'file_read_too_slow' as const };
    const show = (overrides: Partial<DataImport>) => {
      server.use(http.get('*/api/data-imports/import-detail-1', () => HttpResponse.json({ data: buildImport(overrides) })));
      renderPage();
    };

    it('says why, and still offers the run', async () => {
      show({ status: 'draft', parseResult: failed });

      expect(await screen.findByRole('alert')).toHaveTextContent('This file is saved, but it took too long to show what is in it. Run the import without a preview');
      expect(screen.getByRole('button', { name: 'Run Import' })).toBeEnabled();
    });

    it('says nothing about it once the import has run', async () => {
      show({ status: 'ready', parseResult: failed });

      expect(await screen.findByRole('heading', { name: 'Sales Import' })).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  // ================================================================
  // Page header
  // ================================================================

  describe('Page header', () => {
    it('renders the import name as heading', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('heading', { name: 'Sales Import' })).toBeInTheDocument();
      });
    });

    it('renders source file name', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('sales.csv')).toBeInTheDocument();
      });
    });

    it('renders file type chip', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('CSV')).toBeInTheDocument();
      });
    });

    it('renders a back link to the data imports list', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('link', { name: /data imports/i })).toHaveAttribute('href', '/data-imports');
      });
    });
  });

  // ================================================================
  // Tabs
  // ================================================================

  describe('Tabs', () => {
    it('renders Tables and Config tabs', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('tab', { name: 'Tables' })).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Config' })).toBeInTheDocument();
      });
    });

    it('does not render a Runs tab', async () => {
      renderPage();

      await waitFor(() => {
        // Runs tab was removed from the detail page
        expect(screen.queryByRole('tab', { name: /runs/i })).not.toBeInTheDocument();
      });
    });

    it('Tables tab is selected by default', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('tab', { name: 'Tables' })).toHaveAttribute(
          'aria-selected',
          'true',
        );
      });
    });

    it('switches to Config tab', async () => {
      const user = userEvent.setup();
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('tab', { name: 'Config' })).toBeInTheDocument();
      });

      await user.click(screen.getByRole('tab', { name: 'Config' }));

      await waitFor(() => {
        expect(screen.getByRole('tab', { name: 'Config' })).toHaveAttribute(
          'aria-selected',
          'true',
        );
      });
    });
  });

  // ================================================================
  // Run Import button visibility
  // ================================================================

  describe('Run Import button', () => {
    it('shows "Run Import" button for imports in "ready" status', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', () =>
          HttpResponse.json({ data: buildImport({ status: 'ready' }) }),
        ),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /run import/i })).toBeInTheDocument();
      });
    });

    it('shows "Run Import" button for imports in "draft" status', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', () =>
          HttpResponse.json({ data: buildImport({ status: 'draft' }) }),
        ),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /run import/i })).toBeInTheDocument();
      });
    });

    it('shows "Run Import" button for imports in "failed" status', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', () =>
          HttpResponse.json({
            data: buildImport({ status: 'failed', errorMessage: 'Pipeline error' }),
          }),
        ),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /run import/i })).toBeInTheDocument();
      });
    });

    it('does NOT show "Run Import" button when import is actively importing', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', () =>
          HttpResponse.json({ data: buildImport({ status: 'importing' }) }),
        ),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.queryByRole('button', { name: /run import/i })).not.toBeInTheDocument();
      });
    });
  });

  // ================================================================
  // Stats cards
  // ================================================================

  describe('Stats cards', () => {
    it('shows total row count stat', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('5,000')).toBeInTheDocument();
        expect(screen.getByText('Total Rows')).toBeInTheDocument();
      });
    });

    it('shows Source Size stat', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Source Size')).toBeInTheDocument();
      });
    });

    it('shows Output Tables stat', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Output Tables')).toBeInTheDocument();
      });
    });
  });

  // ================================================================
  // Output Tables tab content
  // ================================================================

  describe('Output Tables tab content', () => {
    it('says which sheet each table comes from', async () => {
      const [table] = importWithOutputTables.outputTables!;
      const outputTables = [
        { ...table, tableName: 'sales_2025', sheetName: 'Sales 2025', s3Key: 'a' },
        { ...table, tableName: 'sales_2025_2', sheetName: 'Sales-2025', s3Key: 'b' },
      ];
      server.use(
        http.get('*/api/data-imports/import-detail-1', () => HttpResponse.json({ data: { ...importWithOutputTables, outputTables } })),
      );
      renderPage();

      expect((await screen.findByText('sales_2025')).parentElement).toHaveTextContent('From sheet “Sales 2025”');
      expect(screen.getByText('sales_2025_2').parentElement).toHaveTextContent('From sheet “Sales-2025”');
    });

    it('names the columns with values their type could not hold', async () => {
      const [table] = importWithOutputTables.outputTables!;
      const columns = [{ name: 'id', type: 'BIGINT' }, { name: 'monto', type: 'BIGINT', unfitValues: 2 }, { name: 'fecha', type: 'DATE', unfitValues: 1 }];
      server.use(
        http.get('*/api/data-imports/import-detail-1', () => HttpResponse.json({ data: { ...importWithOutputTables, outputTables: [{ ...table, columns }] } })),
      );
      renderPage();

      expect(await screen.findByText('Left empty, did not fit the type: monto (2), fecha (1)')).toBeInTheDocument();
    });

    it('shows placeholder text when no output tables exist yet', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', () =>
          HttpResponse.json({
            data: buildImport({ status: 'draft', outputTables: null }),
          }),
        ),
      );

      renderPage();

      await waitFor(() => {
        expect(
          screen.getByText(/output tables will appear here after the import completes/i),
        ).toBeInTheDocument();
      });
    });

    it('renders output tables in the table when they exist', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', () =>
          HttpResponse.json({ data: importWithOutputTables }),
        ),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('sales_data')).toBeInTheDocument();
      });

      // Check table headers
      const tableEl = screen.getByRole('table');
      expect(within(tableEl).getByRole('columnheader', { name: 'Table Name' })).toBeInTheDocument();
      expect(within(tableEl).getByRole('columnheader', { name: 'Rows' })).toBeInTheDocument();
      expect(within(tableEl).getByRole('columnheader', { name: 'Columns' })).toBeInTheDocument();
      expect(within(tableEl).getByRole('columnheader', { name: 'Fields' })).toBeInTheDocument();

      const cells = within(within(tableEl).getAllByRole('row')[1]).getAllByRole('cell').map((cell) => cell.textContent);
      expect(cells.slice(0, 5)).toEqual([
        'sales_data',
        (5000).toLocaleString(),
        '4',
        '300.0 KB',
        'data-imports/import-detail-1/tables/run-1/sales_data.parquet',
      ]);
    });

    it('shows a card per output table on a phone, with the same values and no table', async () => {
      const restoreViewport = mockViewportWidth(360);
      try {
        server.use(
          http.get('*/api/data-imports/import-detail-1', () =>
            HttpResponse.json({ data: importWithOutputTables }),
          ),
        );

        renderPage();

        const list = await screen.findByRole('list', { name: 'Output tables' });
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
        const card = within(list).getByRole('listitem');
        expect(within(card).getByText('sales_data')).toBeInTheDocument();
        expect(card).toHaveTextContent(`${(5000).toLocaleString()} rows · 4 columns · 300.0 KB`);
        expect(within(card).getByText('data-imports/import-detail-1/tables/run-1/sales_data.parquet')).toBeInTheDocument();
        expect(within(card).getByText('id: BIGINT')).toBeInTheDocument();
      } finally {
        restoreViewport();
      }
    });

    it('renders column chips for output table', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', () =>
          HttpResponse.json({ data: importWithOutputTables }),
        ),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('id: BIGINT')).toBeInTheDocument();
        expect(screen.getByText('amount: DECIMAL')).toBeInTheDocument();
      });
    });
  });

  // ================================================================
  // Error state
  // ================================================================

  describe('Error state', () => {
    it('shows error alert when failed import has an error message', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', () =>
          HttpResponse.json({
            data: buildImport({
              status: 'failed',
              errorMessage: 'DuckDB conversion error',
            }),
          }),
        ),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Import failed: DuckDB conversion error');
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      });
    });

    it('shows error page when API returns 500', async () => {
      server.use(
        http.get('*/api/data-imports/import-detail-1', () =>
          HttpResponse.json({ message: 'Internal server error' }, { status: 500 }),
        ),
      );

      renderPage();

      await waitFor(() => {
        // Falls into the error/not-found render path
        expect(screen.getByRole('alert')).toBeInTheDocument();
      });
    });
  });

  // ================================================================
  // Delete flow
  // ================================================================

  describe('Delete flow', () => {
    it('opens delete confirmation dialog when Delete button is clicked', async () => {
      const user = userEvent.setup();
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: /delete/i }));

      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByText('Delete Import')).toBeInTheDocument();
      });
    });

    it('calls delete API on confirmation and navigates away', async () => {
      const user = userEvent.setup();
      let deleteCalled = false;

      server.use(
        http.delete('*/api/data-imports/import-detail-1', () => {
          deleteCalled = true;
          return new HttpResponse(null, { status: 204 });
        }),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: /delete/i }));

      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });

      const dialog = screen.getByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: /delete/i }));

      await waitFor(() => {
        expect(deleteCalled).toBe(true);
        expect(mockNavigate).toHaveBeenCalledWith('/data-imports');
      });
    });

    it('closes dialog without deleting when Cancel is clicked', async () => {
      const user = userEvent.setup();
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: /delete/i }));

      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });

      const dialog = screen.getByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: /cancel/i }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
    });
  });
});
