import { useState, useCallback, useEffect, useRef } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Typography,
  Box,
  Paper,
  Stepper,
  Step,
  StepLabel,
  Button,
  TextField,
} from '@mui/material';
import { DataImportFileUpload } from '../components/data-imports/DataImportFileUpload';
import { CsvConfigPanel } from '../components/data-imports/CsvConfigPanel';
import { ExcelSheetSelector } from '../components/data-imports/ExcelSheetSelector';
import { ImportPreview, type TablePreviewEntry } from '../components/data-imports/ImportPreview';
import { ImportProgressCard } from '../components/data-imports/ImportProgressCard';
import { fileProblemText, runsWithoutPreview } from '../components/data-imports/importText';
import { useDataImportRun } from '../hooks/useDataImportRun';
import { sheetPreviewKey, useSheetPreviews, type SheetPreviewState } from '../hooks/useSheetPreviews';
import {
  uploadDataImportFile,
  getDataImportPreview,
  updateDataImport,
} from '../services/api';
import type {
  DataImport,
  CsvParseResult,
  ExcelParseResult,
  FailedParseResult,
  PlannedTable,
  SheetConfig,
} from '../types';
import { ErrorBanner, PageContainer, PageHeader, useBreakpoint } from '../ui';

const STEPS = ['Upload File', 'Configure', 'Review & Name', 'Importing'];

const BACK = { to: '/data-imports', label: 'Data imports' };

/** A step's buttons: right-aligned in a row, stacked full-width (44 px) on a phone with the main action on top. */
const ACTIONS_SX = {
  display: 'flex',
  flexDirection: { xs: 'column-reverse', sm: 'row' },
  justifyContent: 'flex-end',
  gap: { xs: 1, sm: 2 },
  mt: 3,
  '& > .MuiButton-root': { minHeight: { xs: 44, sm: 'auto' } },
} as const;

function buildCsvTablePreview(
  name: string,
  parseResult: CsvParseResult,
): TablePreviewEntry {
  // Create column types as generic string unless we have detected types
  const columns = parseResult.columns.map((col) => ({
    name: typeof col === 'string' ? col : col.name,
    type: typeof col === 'string' ? 'varchar' : col.detectedType,
  }));
  return {
    tableName: name,
    columns,
    sampleRows: parseResult.sampleRows.slice(0, 20),
    estimatedRowCount: parseResult.rowCountEstimate,
  };
}

/** The names come from the API, which gives two sheets that would share one a name each. */
function buildExcelTablePreviews(
  plannedTables: PlannedTable[],
  sheetConfigs: SheetConfig[],
  previews: Record<string, SheetPreviewState>,
): TablePreviewEntry[] {
  return plannedTables.map(({ tableName, sheetName }) => {
    const config = sheetConfigs.find((c) => c.sheetName === sheetName);
    const preview = sheetName ? previews[sheetName] : undefined;
    // Only a preview of the chosen range and header option says what the table holds
    const current = config && preview?.key === sheetPreviewKey(config) ? preview : undefined;
    return {
      tableName,
      sheetName,
      columns: current?.data?.detectedTypes,
      error: current?.error ?? undefined,
      sampleRows: current?.data?.rows.slice(0, 20) ?? [],
      estimatedRowCount: current?.data?.totalRows,
    };
  });
}

export default function NewDataImportPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  /** `?import=` when the page opened: a reload while the import runs. Set later, it changes nothing here. */
  const [startedImportId] = useState(() => searchParams.get('import'));
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);
  const runHook = useDataImportRun();
  const { start: startRun } = runHook;
  const { isPhone } = useBreakpoint();

  const [activeStep, setActiveStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** The file has no preview, but its import can run. */
  const [offersImport, setOffersImport] = useState(false);

  // Step 0: Upload
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [dataImport, setDataImport] = useState<DataImport | null>(null);

  // Step 1: Configure
  const [parseResult, setParseResult] = useState<CsvParseResult | ExcelParseResult | null>(null);

  // CSV config
  const [csvDelimiter, setCsvDelimiter] = useState(',');
  const [csvHasHeader, setCsvHasHeader] = useState(true);
  const [csvEncoding, setCsvEncoding] = useState('UTF-8');

  // Excel config
  const [sheetConfigs, setSheetConfigs] = useState<SheetConfig[]>([]);
  // Kept here: ExcelSheetSelector reads them and the Review step shows them
  const sheetPreviews = useSheetPreviews(dataImport?.id);
  const { previews: excelPreviews, load: loadSheetPreview } = sheetPreviews;

  // Step 2: Name
  const [importName, setImportName] = useState('');

  // Derived: table preview entries for Review step
  const getTablePreviews = (): TablePreviewEntry[] => {
    if (!dataImport || !parseResult) return [];
    if (parseResult.type === 'csv') {
      return [buildCsvTablePreview(importName || dataImport.name, parseResult)];
    } else {
      return buildExcelTablePreviews(dataImport.plannedTables ?? [], sheetConfigs, excelPreviews);
    }
  };

  const handleFileSelected = useCallback(async (file: File) => {
    setError(null);
    setOffersImport(false);
    setIsUploading(true);
    setUploadProgress(null);

    // Derive a name from the filename (strip extension)
    const derivedName = file.name.replace(/\.[^.]+$/, '');

    try {
      const imp = await uploadDataImportFile(file, derivedName, setUploadProgress);
      setDataImport(imp);
      setImportName(derivedName);

      // Fetch parse result
      const preview = await getDataImportPreview(imp.id) as CsvParseResult | ExcelParseResult | FailedParseResult;
      if ('error' in preview) {
        setError(fileProblemText(preview));
        setOffersImport(runsWithoutPreview(preview));
        return;
      }
      setParseResult(preview);

      // Pre-populate config from detected values
      if (preview.type === 'csv') {
        setCsvDelimiter(preview.detectedDelimiter || ',');
        setCsvHasHeader(preview.hasHeader);
        setCsvEncoding(preview.detectedEncoding || 'UTF-8');
      }

      // Auto-advance to configure step
      setActiveStep(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  }, []);

  const canProceedStep1 = (): boolean => {
    if (!parseResult) return false;
    if (parseResult.type === 'excel') {
      return sheetConfigs.length > 0;
    }
    return true;
  };

  const handleProceedToReview = useCallback(async () => {
    if (!dataImport || !parseResult) return;
    setError(null);

    // A change made just before Continue has no preview yet
    if (parseResult.type === 'excel') {
      for (const config of sheetConfigs) {
        if (excelPreviews[config.sheetName]?.key !== sheetPreviewKey(config)) void loadSheetPreview(config);
      }
    }

    // Build the config to save
    const config =
      parseResult.type === 'csv'
        ? {
            delimiter: csvDelimiter,
            hasHeader: csvHasHeader,
            encoding: csvEncoding,
          }
        : {
            sheets: sheetConfigs,
          };

    try {
      setDataImport(await updateDataImport(dataImport.id, { config }));
      setActiveStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save configuration');
    }
  }, [dataImport, parseResult, csvDelimiter, csvHasHeader, csvEncoding, sheetConfigs, excelPreviews, loadSheetPreview]);

  const handleStartImport = useCallback(async () => {
    if (!dataImport) return;
    setError(null);

    try {
      // Save the name first
      await updateDataImport(dataImport.id, {
        name: importName || dataImport.name,
      });

      await startRun(dataImport.id);
      // Changing the address after the person left would bring them back
      if (!onPage.current) return;
      setActiveStep(3);
      setSearchParams({ import: dataImport.id }, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start import');
    }
  }, [dataImport, importName, startRun, setSearchParams]);

  // The page of the import follows its run
  if (startedImportId) return <Navigate to={`/data-imports/${encodeURIComponent(startedImportId)}`} replace />;

  return (
    <PageContainer>
      <PageHeader title="New Data Import" back={BACK} />

      <Stepper
        activeStep={activeStep}
        alternativeLabel={isPhone}
        sx={{ mb: { xs: 3, sm: 4 } }}
      >
        {STEPS.map((label) => (
          <Step key={label}>
            <StepLabel>{label}</StepLabel>
          </Step>
        ))}
      </Stepper>

      <ErrorBanner
        error={error}
        onRetry={offersImport && dataImport ? () => navigate(`/data-imports/${dataImport.id}`) : undefined}
        retryLabel="Open the import"
        onClose={() => setError(null)}
      />

      {activeStep < 3 && (
        <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
          {/* Step 0: Upload File */}
          {activeStep === 0 && (
            <Box>
              <Typography variant="h6" gutterBottom>
                Upload File
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                Upload a CSV or Excel file to begin. The file will be parsed automatically.
              </Typography>
              <DataImportFileUpload
                onFileSelected={handleFileSelected}
                uploadProgress={uploadProgress}
                isUploading={isUploading}
              />
              <Box sx={ACTIONS_SX}>
                <Button onClick={() => navigate('/data-imports')}>Cancel</Button>
              </Box>
            </Box>
          )}

          {/* Step 1: Configure */}
          {activeStep === 1 && parseResult && dataImport && (
            <Box>
              {parseResult.type === 'csv' ? (
                <CsvConfigPanel
                  parseResult={parseResult}
                  delimiter={csvDelimiter}
                  hasHeader={csvHasHeader}
                  encoding={csvEncoding}
                  onDelimiterChange={setCsvDelimiter}
                  onHasHeaderChange={setCsvHasHeader}
                  onEncodingChange={setCsvEncoding}
                />
              ) : (
                <ExcelSheetSelector
                  importId={dataImport.id}
                  parseResult={parseResult as ExcelParseResult}
                  sheetConfigs={sheetConfigs}
                  onSheetConfigsChange={(configs) => {
                    setSheetConfigs(configs);
                  }}
                  sheetPreviews={sheetPreviews}
                />
              )}

              <Box sx={ACTIONS_SX}>
                <Button onClick={() => navigate('/data-imports')}>Cancel</Button>
                <Button
                  variant="contained"
                  onClick={handleProceedToReview}
                  disabled={!canProceedStep1()}
                >
                  Continue
                </Button>
              </Box>
            </Box>
          )}

          {/* Step 2: Review & Name */}
          {activeStep === 2 && dataImport && (
            <Box>
              <Typography variant="h6" gutterBottom>
                Review & Name
              </Typography>

              <TextField
                label="Import Name"
                fullWidth
                value={importName}
                onChange={(e) => setImportName(e.target.value)}
                sx={{ mb: 3 }}
                required
                helperText="Give this import a descriptive name"
              />

              {parseResult && (
                <ImportPreview tables={getTablePreviews()} />
              )}

              <Box sx={ACTIONS_SX}>
                <Button onClick={() => setActiveStep(1)}>Back</Button>
                <Button
                  variant="contained"
                  onClick={handleStartImport}
                  disabled={!importName.trim() || runHook.isStarting}
                >
                  Start Import
                </Button>
              </Box>
            </Box>
          )}
        </Paper>
      )}

      {/* Step 3: Importing */}
      {activeStep === 3 && dataImport && (
        <ImportProgressCard
          following={runHook}
          canWrite
          onTryAgain={() => void handleStartImport()}
          actions={
            <Button
              variant={runHook.run?.progress.canRetry ? 'outlined' : 'contained'}
              onClick={() => navigate(`/data-imports/${dataImport.id}`)}
            >
              View import
            </Button>
          }
        />
      )}
    </PageContainer>
  );
}
