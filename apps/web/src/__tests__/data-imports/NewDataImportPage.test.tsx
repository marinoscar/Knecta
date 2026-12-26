import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';
import NewDataImportPage from '../../pages/NewDataImportPage';
import type { DataImport } from '../../types';

// Mock useNavigate
const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

// Mock usePermissions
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

// Mock useDataImportRun so nothing is polled in tests
vi.mock('../../hooks/useDataImportRun', () => {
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
  return { useDataImportRun: () => following };
});

// Mock API service calls used directly in the page
vi.mock('../../services/api', async () => {
  const actual = await vi.importActual('../../services/api');
  return {
    ...actual,
    uploadDataImportFile: vi.fn(),
    getDataImportPreview: vi.fn(),
    updateDataImport: vi.fn(),
  };
});

// Helper to build a mock DataImport
function buildImport(overrides: Partial<DataImport> = {}): DataImport {
  return {
    id: 'import-new',
    name: 'sales_2026',
    sourceFileName: 'sales_2026.csv',
    sourceFileType: 'csv',
    sourceFileSizeBytes: 512 * 1024,
    sourceStoragePath: '/imports/sales_2026.csv',
    status: 'draft',
    config: null,
    parseResult: null,
    outputTables: null,
    plannedTables: null,
    totalRowCount: null,
    totalSizeBytes: null,
    errorMessage: null,
    createdByUserId: 'user-1',
    createdAt: '2026-02-01T10:00:00Z',
    updatedAt: '2026-02-01T10:00:00Z',
    ...overrides,
  };
}

const csvParseResult = {
  type: 'csv' as const,
  detectedDelimiter: ',',
  detectedEncoding: 'UTF-8',
  hasHeader: true,
  columns: [
    { name: 'id', detectedType: 'BIGINT' },
    { name: 'name', detectedType: 'VARCHAR' },
    { name: 'amount', detectedType: 'DECIMAL' },
  ],
  sampleRows: [
    ['1', 'Alice', '100'],
    ['2', 'Bob', '200'],
  ],
  rowCountEstimate: 5000,
};

describe('NewDataImportPage', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('Step 0: Upload', () => {
    it('renders the Upload File step heading initially', async () => {
      render(<NewDataImportPage />);

      await waitFor(() => {
        // "Upload File" appears in both the stepper label and the step content heading
        const instances = screen.getAllByText('Upload File');
        expect(instances.length).toBeGreaterThanOrEqual(1);
      });
    });

    it('renders the page title "New Data Import"', async () => {
      render(<NewDataImportPage />);

      await waitFor(() => {
        expect(screen.getByText('New Data Import')).toBeInTheDocument();
      });
    });

    it('renders the stepper with all step labels', async () => {
      render(<NewDataImportPage />);

      await waitFor(() => {
        // Each label appears at least once in the stepper
        const uploadFileElements = screen.getAllByText('Upload File');
        expect(uploadFileElements.length).toBeGreaterThanOrEqual(1);
        expect(screen.getByText('Configure')).toBeInTheDocument();
        expect(screen.getAllByText('Review & Name').length).toBeGreaterThanOrEqual(1);
        expect(screen.getByText('Importing')).toBeInTheDocument();
      });
    });

    it('renders the file upload drop zone area', async () => {
      render(<NewDataImportPage />);

      await waitFor(() => {
        // Drop zone contains instructional text about CSV/Excel files
        expect(screen.getByText(/csv or excel/i)).toBeInTheDocument();
      });
    });

    it('renders a Cancel button that navigates away', async () => {
      const user = userEvent.setup();
      render(<NewDataImportPage />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: /cancel/i }));

      expect(mockNavigate).toHaveBeenCalledWith('/data-imports');
    });

    it('shows upload progress and advances to Configure step after successful upload', async () => {
      const { uploadDataImportFile, getDataImportPreview } = await import('../../services/api');
      vi.mocked(uploadDataImportFile).mockResolvedValue(buildImport());
      vi.mocked(getDataImportPreview).mockResolvedValue(csvParseResult);

      render(<NewDataImportPage />);

      // Simulate file drop via the hidden file input
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      if (fileInput) {
        const file = new File(['id,name,amount\n1,Alice,100'], 'sales_2026.csv', {
          type: 'text/csv',
        });
        await userEvent.upload(fileInput, file);
      }

      // Should advance to Configure step (step 1)
      await waitFor(() => {
        expect(screen.getByText('CSV Configuration')).toBeInTheDocument();
      });
    });

    it('shows error alert when upload fails', async () => {
      const { uploadDataImportFile } = await import('../../services/api');
      vi.mocked(uploadDataImportFile).mockRejectedValue(new Error('Upload failed: 413'));

      render(<NewDataImportPage />);

      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      if (fileInput) {
        const file = new File(['data'], 'large.csv', { type: 'text/csv' });
        await userEvent.upload(fileInput, file);
      }

      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
      });
    });
  });

  describe('Upload', () => {
    const upload = () =>
      userEvent.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File(['a,b'], 'ventas.csv', { type: 'text/csv' }));

    it('shows how much was sent, then that the file is being read', async () => {
      const { uploadDataImportFile } = await import('../../services/api');
      let sent: (percent: number) => void = () => undefined;
      vi.mocked(uploadDataImportFile).mockImplementation((_file, _name, onProgress) => {
        sent = onProgress!;
        return new Promise(() => undefined);
      });
      render(<NewDataImportPage />);
      await upload();

      act(() => sent(42));
      expect(screen.getByText('42%')).toBeInTheDocument();
      expect(screen.getByRole('progressbar', { name: 'Uploading…' })).toHaveAttribute('aria-valuenow', '42');

      act(() => sent(100));
      expect(screen.getByRole('progressbar', { name: 'Reading the file…' })).not.toHaveAttribute('aria-valuenow');
      expect(screen.queryByText('100%')).not.toBeInTheDocument();
    });

    it('stays on the upload when Knecta could not read the file', async () => {
      const { uploadDataImportFile, getDataImportPreview } = await import('../../services/api');
      vi.mocked(uploadDataImportFile).mockResolvedValue(buildImport());
      vi.mocked(getDataImportPreview).mockResolvedValue({ type: 'excel', error: 'Parse failed' } as never);
      render(<NewDataImportPage />);
      await upload();

      expect(await screen.findByRole('alert')).toHaveTextContent('Knecta could not read this file.');
      expect(document.querySelector('input[type="file"]')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open the import' })).not.toBeInTheDocument();
    });

    it.each([
      ['file_too_complex', 'This file is too large to read.', false],
      ['file_read_too_slow', 'it took too long to show what is in it', true],
      ['file_reader_stopped', 'reading it stopped unexpectedly', true],
      ['file_unreadable', 'Knecta could not read this file.', false],
      ['a_newer_code', 'Knecta could not read this file.', false],
    ])('says why there is no preview (%s), and offers the import when it can still run', async (errorCode, words, canRun) => {
      const { uploadDataImportFile, getDataImportPreview } = await import('../../services/api');
      vi.mocked(uploadDataImportFile).mockResolvedValue(buildImport());
      vi.mocked(getDataImportPreview).mockResolvedValue({ type: 'excel', error: 'Said by the API', errorCode });
      render(<NewDataImportPage />);
      await upload();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(words);
      expect(alert).not.toHaveTextContent(errorCode);
      const open = within(alert).queryByRole('button', { name: 'Open the import' });
      if (!canRun) return expect(open).not.toBeInTheDocument();
      await userEvent.click(open!);
      expect(mockNavigate).toHaveBeenCalledWith('/data-imports/import-new');
    });
  });

  describe('Step 2: Review & Name', () => {
    async function advanceToReviewStep() {
      const { uploadDataImportFile, getDataImportPreview, updateDataImport } =
        await import('../../services/api');
      vi.mocked(uploadDataImportFile).mockResolvedValue(buildImport());
      vi.mocked(getDataImportPreview).mockResolvedValue(csvParseResult);
      vi.mocked(updateDataImport).mockResolvedValue(buildImport());

      render(<NewDataImportPage />);

      // Step 0 → Step 1 via file upload
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      if (fileInput) {
        const file = new File(['id,name\n1,Alice'], 'data.csv', { type: 'text/csv' });
        await userEvent.upload(fileInput, file);
      }

      await waitFor(() => {
        expect(screen.getByText('CSV Configuration')).toBeInTheDocument();
      });

      // Step 1 → Step 2 via Continue button
      await userEvent.click(screen.getByRole('button', { name: /continue/i }));

      await waitFor(() => {
        // "Review & Name" appears in both stepper and content heading; verify it's present
        expect(screen.getAllByText('Review & Name').length).toBeGreaterThanOrEqual(1);
      });
    }

    it('renders Review & Name heading', async () => {
      await advanceToReviewStep();
      // Heading appears in stepper label and content heading
      expect(screen.getAllByText('Review & Name').length).toBeGreaterThanOrEqual(2);
    });

    it('renders Import Name text field', async () => {
      await advanceToReviewStep();
      expect(screen.getByLabelText(/import name/i)).toBeInTheDocument();
    });

    it('Start Import button is disabled when name is empty', async () => {
      await advanceToReviewStep();
      const nameField = screen.getByLabelText(/import name/i);
      await userEvent.clear(nameField);
      expect(
        screen.getByRole('button', { name: /start import/i }),
      ).toBeDisabled();
    });

    it('Back button returns to Configure step', async () => {
      await advanceToReviewStep();
      await userEvent.click(screen.getByRole('button', { name: /back/i }));

      await waitFor(() => {
        expect(screen.getByText('CSV Configuration')).toBeInTheDocument();
      });
    });

    it('renders column names from object format in the Review step preview', async () => {
      await advanceToReviewStep();

      // ImportPreview renders column chips as "name: type" — verify .name is extracted
      // and "[object Object]" is never shown
      await waitFor(() => {
        expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument();
      });

      // Column chips show "name: detectedType" format via ImportPreview
      expect(screen.getByText('id: BIGINT')).toBeInTheDocument();
      expect(screen.getByText('name: VARCHAR')).toBeInTheDocument();
      expect(screen.getByText('amount: DECIMAL')).toBeInTheDocument();
    });
  });

  describe('Review of an Excel file', () => {
    const sheet = (name: string) => ({ name, rowCount: 10, colCount: 2, hasMergedCells: false });

    it('shows the table that each sheet becomes, as the API names them', async () => {
      server.use(http.post('*/api/data-imports/*/preview', () => HttpResponse.json({ columns: [], rows: [], totalRows: 0, detectedTypes: [] })));
      const { uploadDataImportFile, getDataImportPreview, updateDataImport } = await import('../../services/api');
      const sheets = ['Sales 2025', 'Sales-2025'];
      // What the upload answers: the names before anything is chosen
      vi.mocked(uploadDataImportFile).mockResolvedValue(
        buildImport({ sourceFileType: 'excel', plannedTables: [{ sheetName: 'Sales 2025', tableName: 'before_the_choice' }] }),
      );
      vi.mocked(getDataImportPreview).mockResolvedValue({ type: 'excel', sheets: sheets.map(sheet) });
      vi.mocked(updateDataImport).mockResolvedValue(
        buildImport({
          sourceFileType: 'excel',
          plannedTables: [
            { sheetName: 'Sales 2025', tableName: 'sales_2025' },
            { sheetName: 'Sales-2025', tableName: 'sales_2025_2' },
          ],
        }),
      );
      render(<NewDataImportPage />);
      await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File(['x'], 'ventas.xlsx'));
      await screen.findByText('Select Sheets to Import');
      for (const box of screen.getAllByRole('checkbox')) await userEvent.click(box);
      await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

      const first = await screen.findByRole('heading', { name: 'sales_2025' });
      expect(first.parentElement).toHaveTextContent('From sheet “Sales 2025”');
      expect(screen.getByRole('heading', { name: 'sales_2025_2' }).parentElement).toHaveTextContent('From sheet “Sales-2025”');
      expect(screen.queryByText('before_the_choice')).not.toBeInTheDocument();
      expect(updateDataImport).toHaveBeenCalledWith('import-new', { config: { sheets: sheets.map((sheetName) => ({ sheetName, hasHeader: true })) } });
    });
    const answer = (...names: string[]) => ({
      columns: names.map((name) => ({ name, detectedType: 'VARCHAR' })),
      rows: [names.map((name) => `${name}-1`)],
      totalRows: 1,
      detectedTypes: names.map((name) => ({ name, type: 'VARCHAR' })),
    });

    type Asked = { sheetName: string; hasHeader: boolean };

    /** Uploads a workbook and chooses every sheet; the API answers each sheet preview with `preview`. */
    async function chooseSheets(sheetNames: string[], preview: (asked: Asked) => Response | Promise<Response>) {
      server.use(http.post('*/api/data-imports/*/preview', async ({ request }) => preview((await request.json()) as Asked)));
      const { uploadDataImportFile, getDataImportPreview, updateDataImport } = await import('../../services/api');
      const imp = buildImport({ sourceFileType: 'excel', plannedTables: sheetNames.map((n) => ({ sheetName: n, tableName: n.toLowerCase() })) });
      vi.mocked(uploadDataImportFile).mockResolvedValue(imp);
      vi.mocked(getDataImportPreview).mockResolvedValue({ type: 'excel', sheets: sheetNames.map(sheet) });
      vi.mocked(updateDataImport).mockResolvedValue(imp);
      render(<NewDataImportPage />);
      await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File(['x'], 'ventas.xlsx'));
      await screen.findByText('Select Sheets to Import');
      for (const box of screen.getAllByRole('checkbox')) await userEvent.click(box);
    }
    const proceed = () => userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    const tableOf = async (name: string) => within(await screen.findByRole('group', { name }));

    it('shows the columns and count of each table, one column in the singular', async () => {
      await chooseSheets(['Pedidos', 'Notas'], ({ sheetName }) =>
        HttpResponse.json(sheetName === 'Pedidos' ? answer('pedido', 'cliente', 'total') : answer('nota')),
      );
      await waitFor(() => expect(screen.getAllByText(/^Preview \(/)).toHaveLength(2));
      await proceed();

      const orders = await tableOf('pedidos');
      expect(orders.getByText('3 columns')).toBeInTheDocument();
      expect(orders.getByText('cliente: VARCHAR')).toBeInTheDocument();
      expect(orders.getByText('~1 row')).toBeInTheDocument();
      const notes = await tableOf('notas');
      expect(notes.getByText('1 column')).toBeInTheDocument();
      expect(notes.getByText('nota: VARCHAR')).toBeInTheDocument();
      expect(notes.getByText('Sample data (first 1 row)')).toBeInTheDocument();
    });

    it('says that a preview is still loading, then shows its columns', async () => {
      let answerNow: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (answerNow = resolve));
      await chooseSheets(['Pedidos'], async () => {
        await held;
        return HttpResponse.json(answer('pedido'));
      });
      await proceed();

      const orders = await tableOf('pedidos');
      expect(orders.getByRole('status')).toHaveTextContent('Loading the columns');
      expect(orders.queryByText(/\d+ columns?$/)).not.toBeInTheDocument();
      act(() => answerNow());
      expect(await orders.findByText('1 column')).toBeInTheDocument();
    });

    it('says that a preview failed, and counts no column', async () => {
      await chooseSheets(['Pedidos'], () => HttpResponse.json({ message: 'The sheet took too long' }, { status: 422 }));
      await screen.findByText(/Preview failed/);
      await proceed();

      const orders = await tableOf('pedidos');
      expect(orders.getByRole('alert')).toHaveTextContent('The columns could not be shown: The sheet took too long');
      expect(orders.queryByText(/\d+ columns?$/)).not.toBeInTheDocument();
    });

    it('shows the columns for the header option chosen just before Continue', async () => {
      await chooseSheets(['Pedidos'], ({ hasHeader }) => HttpResponse.json(hasHeader ? answer('pedido') : answer('col_0')));
      await screen.findByText(/^Preview \(/);
      await userEvent.click(screen.getByLabelText('First row is header'));
      await proceed();

      const orders = await tableOf('pedidos');
      expect(await orders.findByText('col_0: VARCHAR')).toBeInTheDocument();
      expect(orders.queryByText('pedido: VARCHAR')).not.toBeInTheDocument();
    });

    it('reads a sheet again when it is chosen anew with other options', async () => {
      await chooseSheets(['Pedidos'], ({ hasHeader }) => HttpResponse.json(hasHeader ? answer('pedido') : answer('col_0')));
      await userEvent.click(screen.getByLabelText('First row is header'));
      await screen.findByRole('columnheader', { name: /col_0/ });
      // Unchoose and choose: the sheet has a header again
      const [box] = screen.getAllByRole('checkbox');
      await userEvent.click(box);
      await userEvent.click(box);
      await proceed();

      const orders = await tableOf('pedidos');
      expect(await orders.findByText('pedido: VARCHAR')).toBeInTheDocument();
      expect(orders.queryByText('col_0: VARCHAR')).not.toBeInTheDocument();
    });

    it('says that a sheet or range without data is left out', async () => {
      await chooseSheets(['Pedidos'], () => HttpResponse.json(answer()));
      await screen.findByText(/this sheet will be left out/);
      await proceed();

      const orders = await tableOf('pedidos');
      expect(orders.getByText(/No data here, so this sheet will be left out/)).toBeInTheDocument();
      expect(orders.queryByText(/\d+ columns?$/)).not.toBeInTheDocument();
    });
  });

  describe('Step 3: Importing', () => {
    it('renders Importing step heading when activeStep is 3', async () => {
      const { uploadDataImportFile, getDataImportPreview, updateDataImport } =
        await import('../../services/api');

      vi.mocked(uploadDataImportFile).mockResolvedValue(buildImport());
      vi.mocked(getDataImportPreview).mockResolvedValue(csvParseResult);
      vi.mocked(updateDataImport).mockResolvedValue(buildImport({ name: 'My Import' }));

      render(<NewDataImportPage />);

      // Upload → Configure
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      if (fileInput) {
        await userEvent.upload(
          fileInput,
          new File(['id,name\n1,Alice'], 'data.csv', { type: 'text/csv' }),
        );
      }

      await waitFor(() =>
        expect(screen.getByText('CSV Configuration')).toBeInTheDocument(),
      );

      // Configure → Review
      await userEvent.click(screen.getByRole('button', { name: /continue/i }));

      await waitFor(() =>
        expect(screen.getAllByText('Review & Name').length).toBeGreaterThanOrEqual(1),
      );

      // Review → Importing
      const nameField = screen.getByLabelText(/import name/i);
      await userEvent.clear(nameField);
      await userEvent.type(nameField, 'My Import');

      await userEvent.click(screen.getByRole('button', { name: /start import/i }));

      await waitFor(() => {
        // "Importing" appears in stepper label and content heading
        expect(screen.getAllByText('Importing').length).toBeGreaterThanOrEqual(1);
      });
    });

    function Address() {
      const { pathname, search } = useLocation();
      return <output data-testid="address">{pathname + search}</output>;
    }
    const routes = (
      <>
        <Address />
        <Routes>
          <Route path="/data-imports/new" element={<NewDataImportPage />} />
          <Route path="/data-imports/:id" element={<p>The page of the import</p>} />
        </Routes>
      </>
    );

    it('names the import in the address once the run started, and stays on the wizard', async () => {
      const { uploadDataImportFile, getDataImportPreview, updateDataImport } = await import('../../services/api');
      vi.mocked(uploadDataImportFile).mockResolvedValue(buildImport());
      vi.mocked(getDataImportPreview).mockResolvedValue(csvParseResult);
      vi.mocked(updateDataImport).mockResolvedValue(buildImport());
      render(routes, { wrapperOptions: { route: '/data-imports/new' } });

      await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File(['id,name\n1,Ana'], 'data.csv', { type: 'text/csv' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
      const start = await screen.findByRole('button', { name: 'Start Import' });
      expect(screen.getByTestId('address')).toHaveTextContent(/^\/data-imports\/new$/);
      await userEvent.click(start);

      await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/data-imports/new?import=import-new'));
      expect(screen.getByRole('heading', { name: 'New Data Import' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Start Import' })).not.toBeInTheDocument();
    });

    it('opens the page of the import from that address, as a reload does', () => {
      render(routes, { wrapperOptions: { route: '/data-imports/new?import=import-new' } });
      expect(screen.getByText('The page of the import')).toBeInTheDocument();
      expect(screen.getByTestId('address')).toHaveTextContent(/^\/data-imports\/import-new$/);
    });
  });
});
