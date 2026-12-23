import { useState, useEffect, useMemo, useRef } from 'react';
import {
  Box,
  Paper,
  Typography,
  Stepper,
  Step,
  StepLabel,
  Button,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Checkbox,
  CircularProgress,
  Alert,
  Chip,
  Divider,
  Card,
  CardContent,
  TextField,
  ToggleButtonGroup,
  ToggleButton,
} from '@mui/material';
import {
  ArrowBack as ArrowBackIcon,
  ArrowForward as ArrowForwardIcon,
  PlayArrow as PlayArrowIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import InputAdornment from '@mui/material/InputAdornment';
import { useNavigate, useLocation } from 'react-router-dom';
import { useConnections } from '../hooks/useConnections';
import { useDiscovery } from '../hooks/useDiscovery';
import { useDataImports } from '../hooks/useDataImports';
import { usePermissions } from '../hooks/usePermissions';
import { EmptyState, PageContainer, PageHeader, useBreakpoint } from '../ui';
import { createSemanticModelRun } from '../services/api';
import { contextSizeMessage } from '../services/semanticModelSuggestions';
import type { RetryRun } from '../services/semanticModelRuns';
import type { DataConnection, DataImport, TableInfo } from '../types';
import { AgentLog } from '../components/semantic-models/AgentLog';

type SourceType = 'connection' | 'import';

function getDatabaseLabel(dbType: string | undefined): string {
  if (dbType === 's3') return 'Bucket';
  if (dbType === 'azure_blob') return 'Container';
  return 'Database';
}

function getSchemaLabel(dbType: string | undefined): string {
  if (dbType === 's3' || dbType === 'azure_blob') return 'Folder';
  return 'Schema';
}

function isFileStore(dbType: string | undefined): boolean {
  return dbType === 's3' || dbType === 'azure_blob';
}

/** "PUBLIC, SALES, HR and 4 more": the first few names of a list, then how many are left. */
function firstNames(names: string[], max = 3): string {
  const shown = names.slice(0, max).join(', ');
  const rest = names.length - max;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}


/** Only a stated `false` blocks a connection: an answer without capabilities keeps it selectable. */
const canListTables = (conn: DataConnection) => conn.capabilities?.discovery !== false;

const BACK = { to: '/semantic-models', label: 'Semantic models' };

export default function NewSemanticModelPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { hasPermission } = usePermissions();
  const canGenerate = hasPermission('semantic_models:generate');
  const { isPhone } = useBreakpoint();

  const [activeStep, setActiveStep] = useState(0);
  const [sourceType, setSourceType] = useState<SourceType>('connection');
  const [selectedConnection, setSelectedConnection] = useState<DataConnection | null>(null);
  const [selectedImport, setSelectedImport] = useState<DataImport | null>(null);
  const [selectedDatabase, setSelectedDatabase] = useState('');
  const [selectedTables, setSelectedTables] = useState<string[]>([]); // "schema.table" format
  const [isStarting, setIsStarting] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modelName, setModelName] = useState('');
  const [modelInstructions, setModelInstructions] = useState('');
  const [tableSearch, setTableSearch] = useState('');
  // SMQ.14: a retried run (Runs list, run page) brings its source, tables, name and instructions.
  // The ref keeps the retry values alive across the effects that reset the downstream selections.
  const retryRef = useRef<RetryRun | null>((location.state as { retryRun?: RetryRun } | null)?.retryRun ?? null);
  const retryApplied = useRef(false);

  const { connections, fetchConnections, isLoading: connectionsLoading } = useConnections();
  const {
    databases,
    schemas,
    tables,
    isLoading: discoveryLoading,
    fetchDatabases,
    fetchSchemas,
    fetchTables,
    reset,
    error: discoveryError,
    schemasLoaded,
    tablesLoaded,
  } = useDiscovery();
  const { imports, isLoading: importsLoading, fetchImports } = useDataImports();

  // Fetch connections on mount
  useEffect(() => {
    fetchConnections({ pageSize: 100 });
  }, [fetchConnections]);

  // Fetch ready imports when source type switches to 'import'
  useEffect(() => {
    if (sourceType === 'import') {
      fetchImports({ status: 'ready', pageSize: 100 });
    }
  }, [sourceType, fetchImports]);

  // When connection changes, fetch databases and reset downstream state
  useEffect(() => {
    if (selectedConnection) {
      const retry = retryRef.current?.connectionId === selectedConnection.id ? retryRef.current : null;
      setSelectedDatabase(retry ? retry.databaseName : '');
      setSelectedTables(retry ? retry.selectedTables : []);
      setTableSearch('');
      reset();
      fetchDatabases(selectedConnection.id);
    }
  }, [selectedConnection, fetchDatabases, reset]);

  // When database changes, fetch schemas
  useEffect(() => {
    if (selectedConnection && selectedDatabase) {
      const retry = retryRef.current;
      if (retry && retry.connectionId === selectedConnection.id && retry.databaseName === selectedDatabase) {
        setSelectedTables(retry.selectedTables);
        retryRef.current = null;
      } else {
        setSelectedTables([]);
      }
      fetchSchemas(selectedConnection.id, selectedDatabase);
    }
  }, [selectedConnection, selectedDatabase, fetchSchemas]);

  // When schemas load, fetch tables for each schema. Only schemas answered for the selected
  // database count: right after the database changes, `schemas` still holds the previous one's.
  useEffect(() => {
    if (selectedConnection && selectedDatabase && schemasLoaded) {
      schemas
        .filter((schema) => schema.database === selectedDatabase)
        .forEach((schema) => {
          fetchTables(selectedConnection.id, selectedDatabase, schema.name);
        });
    }
  }, [selectedConnection, selectedDatabase, schemas, schemasLoaded, fetchTables]);

  // Handle retry state from location: same source and tables, and the run's name and instructions
  useEffect(() => {
    const retryRun = retryRef.current;
    if (!retryRun || retryApplied.current || connections.length === 0) return;
    const conn = connections.find((c) => c.id === retryRun.connectionId);
    if (!conn || !canListTables(conn)) return;
    retryApplied.current = true;
    setModelName(retryRun.name ?? '');
    setModelInstructions(retryRun.instructions ?? '');
    setSelectedConnection(conn);
    setActiveStep(3); // Go directly to Review step
  }, [connections]);

  // Derive contextual step labels based on selected connection type
  const dbLabel = getDatabaseLabel(selectedConnection?.dbType);
  const schemaLabel = getSchemaLabel(selectedConnection?.dbType);

  const wizardSteps = useMemo(() => {
    if (sourceType === 'import') {
      return ['Select Source', 'Select Tables', 'Generate Model'];
    }
    return ['Select Source', `Select ${dbLabel}`, 'Select Tables', 'Generate Model'];
  }, [sourceType, dbLabel]);

  // The table step of a connection is loading until the schemas, then the tables of every schema,
  // have answered. After an error nothing more is awaited: the alert says what happened.
  const tablesStepLoading =
    sourceType === 'connection' &&
    (discoveryLoading || (!discoveryError && (!schemasLoaded || (schemas.length > 0 && !tablesLoaded))));

  const handleRetryDiscovery = () => {
    if (selectedConnection && selectedDatabase) {
      fetchSchemas(selectedConnection.id, selectedDatabase);
    }
  };
  const retryDiscoveryAction = { key: 'retry-discovery', label: 'Try again', onClick: handleRetryDiscovery };

  // Why the table step of a connection has nothing to select (#527)
  const dbTerm = dbLabel.toLowerCase();
  const schemaTerm = schemaLabel.toLowerCase();
  const fileStore = isFileStore(selectedConnection?.dbType);
  const noSchemasBody = fileStore
    ? `The connection cannot see any ${schemaTerm} in this ${dbTerm}. Check that its credentials can list the ${dbTerm}, then try again.`
    : `The connection's role cannot see any ${schemaTerm} in this ${dbTerm}. Grant it USAGE on the ${schemaTerm}s and SELECT on their tables, then try again.`;
  const schemasFound = `${schemas.length} ${schemaTerm}${schemas.length === 1 ? '' : 's'} (${firstNames(schemas.map((s) => s.name))})`;
  const noTablesBody = fileStore
    ? `The connection found ${schemasFound} but no file it can read as a table. Check that its credentials can read the files, then try again.`
    : `The connection found ${schemasFound} but no table or view it can read. Grant the connection's role SELECT on the tables and views, then try again.`;

  // Step index helpers
  const isSelectSourceStep = activeStep === 0;
  const isSelectDatabaseStep = sourceType === 'connection' && activeStep === 1;
  const isSelectTablesStep = sourceType === 'import' ? activeStep === 1 : activeStep === 2;
  const isGenerateStep = sourceType === 'import' ? activeStep === 2 : activeStep === 3;

  // Filter only successfully tested connections
  const testedConnections = useMemo(
    () => connections.filter((conn) => conn.lastTestResult === true),
    [connections]
  );

  // Derive tables from import outputTables
  const importTables = useMemo<TableInfo[]>(() => {
    if (!selectedImport?.outputTables) return [];
    return selectedImport.outputTables.map((ot) => ({
      name: ot.tableName,
      schema: '_root',
      database: '',
      type: 'TABLE' as const,
      rowCountEstimate: ot.rowCount,
    }));
  }, [selectedImport]);

  // Group tables by schema — unified for both flows
  const activeTablesBySchema = useMemo(() => {
    const source = sourceType === 'import' ? importTables : tables;
    const grouped = new Map<string, TableInfo[]>();
    source.forEach((table) => {
      const existing = grouped.get(table.schema) || [];
      grouped.set(table.schema, [...existing, table]);
    });
    return grouped;
  }, [sourceType, importTables, tables]);

  // The table step's search (SMQ.14): tables whose name or schema contains the text
  const visibleTablesBySchema = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return activeTablesBySchema;
    const out = new Map<string, TableInfo[]>();
    activeTablesBySchema.forEach((list, schema) => {
      const hits = list.filter((t) => t.name.toLowerCase().includes(q) || `${t.schema}.${t.name}`.toLowerCase().includes(q));
      if (hits.length > 0) out.set(schema, hits);
    });
    return out;
  }, [activeTablesBySchema, tableSearch]);

  // Check if all tables in a schema are selected
  const isSchemaFullySelected = (schemaName: string): boolean => {
    const schemaTables = visibleTablesBySchema.get(schemaName) || [];
    if (schemaTables.length === 0) return false;
    return schemaTables.every((t) => selectedTables.includes(`${t.schema}.${t.name}`));
  };

  const handleSelectAllSchema = (schemaName: string) => {
    const schemaTables = visibleTablesBySchema.get(schemaName) || [];
    const tableKeys = schemaTables.map((t) => `${t.schema}.${t.name}`);

    if (isSchemaFullySelected(schemaName)) {
      // Deselect all
      setSelectedTables((prev) => prev.filter((t) => !tableKeys.includes(t)));
    } else {
      // Select all
      setSelectedTables((prev) => [...new Set([...prev, ...tableKeys])]);
    }
  };

  const handleToggleTable = (tableKey: string) => {
    setSelectedTables((prev) =>
      prev.includes(tableKey) ? prev.filter((t) => t !== tableKey) : [...prev, tableKey]
    );
  };

  const handleSourceTypeChange = (newType: SourceType) => {
    if (newType === sourceType) return;
    setSourceType(newType);
    setSelectedConnection(null);
    setSelectedImport(null);
    setSelectedDatabase('');
    setSelectedTables([]);
    setError(null);
    setModelName('');
    setModelInstructions('');
    reset();
  };

  const handleNext = () => {
    setError(null);
    if (activeStep < wizardSteps.length - 1) {
      setActiveStep((prev) => prev + 1);
    }
  };

  const handleBack = () => {
    setError(null);
    if (activeStep > 0) {
      setActiveStep((prev) => prev - 1);
    }
  };

  const canProceed = () => {
    if (isSelectSourceStep) {
      return sourceType === 'import' ? selectedImport !== null : selectedConnection !== null;
    }
    if (isSelectDatabaseStep) return selectedDatabase !== '';
    if (isSelectTablesStep) return selectedTables.length > 0;
    if (isGenerateStep) return modelName.trim().length > 0;
    return false;
  };

  const handleStartAgent = async () => {
    if (sourceType === 'import') {
      if (!selectedImport || !selectedImport.connectionId) {
        setError('Selected import has no connection. Please re-run the import.');
        return;
      }
      if (selectedTables.length === 0) {
        setError('Please select at least one table');
        return;
      }
      const bucket = (selectedImport.connection?.options?.bucket as string) || '';
      if (!bucket) {
        setError('Import connection has no bucket configured. Please re-run the import.');
        return;
      }
      setIsStarting(true);
      setError(null);
      try {
        const run = await createSemanticModelRun({
          connectionId: selectedImport.connectionId,
          databaseName: bucket,
          selectedSchemas: ['_root'],
          selectedTables,
          name: modelName,
          instructions: modelInstructions || undefined,
          dataImportId: selectedImport.id,
        });
        setRunId(run.id);
      } catch (err) {
        setError(contextSizeMessage(err) ?? (err instanceof Error ? err.message : 'Failed to start agent'));
      } finally {
        setIsStarting(false);
      }
    } else {
      if (!selectedConnection || !selectedDatabase || selectedTables.length === 0) {
        setError('Please ensure all selections are made');
        return;
      }
      setIsStarting(true);
      setError(null);
      try {
        const selectedSchemaNames = [...new Set(selectedTables.map((t) => t.split('.')[0]))];
        const run = await createSemanticModelRun({
          connectionId: selectedConnection.id,
          databaseName: selectedDatabase,
          selectedSchemas: selectedSchemaNames,
          selectedTables,
          name: modelName,
          instructions: modelInstructions || undefined,
        });
        setRunId(run.id);
      } catch (err) {
        setError(contextSizeMessage(err) ?? (err instanceof Error ? err.message : 'Failed to start agent'));
      } finally {
        setIsStarting(false);
      }
    }
  };

  const handleRetry = () => {
    setRunId(null);
    setError(null);
  };

  const handleExit = () => {
    navigate('/semantic-models');
  };

  if (!canGenerate) {
    return (
      <PageContainer>
        <PageHeader title="New Semantic Model" back={BACK} />
        <Alert severity="error">
          You do not have permission to generate semantic models. Please contact your administrator.
        </Alert>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="New Semantic Model"
        subtitle="Follow the steps to configure and generate a new semantic model"
        back={BACK}
      />

      <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 }, mb: 3 }}>
            <Stepper
              activeStep={activeStep}
              orientation={isPhone ? 'vertical' : 'horizontal'}
              sx={{ mb: { xs: 3, sm: 4 } }}
            >
              {wizardSteps.map((label) => (
                <Step key={label}>
                  <StepLabel>{label}</StepLabel>
                </Step>
              ))}
            </Stepper>

            {error && (
              <Alert severity="error" sx={{ mb: 2 }}>
                {error}
              </Alert>
            )}

            {discoveryError && (
              <Alert severity="error" sx={{ mb: 2 }}>
                {discoveryError}
              </Alert>
            )}

            {/* Step 0: Select Source */}
            {isSelectSourceStep && (
              <Box>
                <Typography variant="h6" gutterBottom>
                  Select Source
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                  Choose whether to generate a semantic model from a live database connection or a completed data import
                </Typography>

                <ToggleButtonGroup
                  value={sourceType}
                  exclusive
                  onChange={(_e, value) => {
                    if (value !== null) handleSourceTypeChange(value as SourceType);
                  }}
                  fullWidth={isPhone}
                  sx={{ mb: 3 }}
                >
                  <ToggleButton value="connection">Database Connection</ToggleButton>
                  <ToggleButton value="import">Data Import</ToggleButton>
                </ToggleButtonGroup>

                {sourceType === 'connection' && (
                  <>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                      Choose a tested connection to use for the semantic model
                    </Typography>

                    {connectionsLoading ? (
                      <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                        <CircularProgress />
                      </Box>
                    ) : testedConnections.length === 0 ? (
                      <Alert severity="info">
                        No tested connections available. Please create and test a connection first.
                      </Alert>
                    ) : (
                      <FormControl fullWidth>
                        <InputLabel>Connection</InputLabel>
                        <Select
                          value={selectedConnection?.id || ''}
                          onChange={(e) => {
                            const conn = testedConnections.find((c) => c.id === e.target.value);
                            if (conn?.id !== selectedConnection?.id) {
                              // The selected database belongs to the previous connection: clear it
                              // with the connection, so nothing is asked of the new one with it.
                              setSelectedDatabase('');
                              setSelectedTables([]);
                            }
                            setSelectedConnection(conn || null);
                          }}
                          label="Connection"
                        >
                          {testedConnections.map((conn) => (
                            <MenuItem
                              key={conn.id}
                              value={conn.id}
                              disabled={!canListTables(conn)}
                              // The reason has to stay readable, so the row is greyed by colour, not by opacity
                              sx={{ whiteSpace: 'normal', '&.Mui-disabled': { opacity: 1, color: 'text.secondary' } }}
                            >
                              <Box sx={{ minWidth: 0 }}>
                                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                  {conn.name}
                                  <Chip label={conn.dbType} size="small" />
                                  <Chip label="Connected" color="success" size="small" />
                                </Box>
                                {!canListTables(conn) && (
                                  <Typography variant="caption" component="div">
                                    Knecta cannot list tables for this type yet
                                  </Typography>
                                )}
                              </Box>
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                    )}
                  </>
                )}

                {sourceType === 'import' && (
                  <>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                      Choose a completed data import to use for the semantic model
                    </Typography>

                    {importsLoading ? (
                      <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                        <CircularProgress />
                      </Box>
                    ) : imports.length === 0 ? (
                      <Alert severity="info">
                        No completed imports available. Please run a data import first.
                      </Alert>
                    ) : (
                      <FormControl fullWidth>
                        <InputLabel>Data Import</InputLabel>
                        <Select
                          value={selectedImport?.id || ''}
                          onChange={(e) => {
                            const imp = imports.find((i) => i.id === e.target.value);
                            setSelectedImport(imp || null);
                            setSelectedTables([]);
                          }}
                          label="Data Import"
                        >
                          {imports.map((imp) => (
                            <MenuItem key={imp.id} value={imp.id}>
                              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                {imp.name}
                                <Chip label={imp.sourceFileType.toUpperCase()} size="small" />
                                {imp.outputTables && (
                                  <Chip
                                    label={`${imp.outputTables.length} table${imp.outputTables.length !== 1 ? 's' : ''}`}
                                    size="small"
                                    variant="outlined"
                                  />
                                )}
                              </Box>
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                    )}
                  </>
                )}
              </Box>
            )}

            {/* Step 2 (connection only): Select Database / Bucket / Container */}
            {isSelectDatabaseStep && (
              <Box>
                <Typography variant="h6" gutterBottom>
                  Select {dbLabel}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  Choose which {dbLabel.toLowerCase()} to analyze
                </Typography>

                {discoveryLoading ? (
                  <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                    <CircularProgress />
                  </Box>
                ) : databases.length === 0 ? (
                  <Alert severity="info">No {dbLabel.toLowerCase()}s found for this connection.</Alert>
                ) : (
                  <FormControl fullWidth>
                    <InputLabel>{dbLabel}</InputLabel>
                    <Select
                      value={selectedDatabase}
                      onChange={(e) => setSelectedDatabase(e.target.value)}
                      label={dbLabel}
                    >
                      {databases.map((db) => (
                        <MenuItem key={db.name} value={db.name}>
                          {db.name}
                        </MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                )}
              </Box>
            )}

            {/* Select Tables step */}
            {isSelectTablesStep && (
              <Box>
                <Typography variant="h6" gutterBottom>
                  {sourceType === 'import' ? 'Select Tables' : `Select ${schemaLabel}s and Tables`}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  Choose which tables to include in the semantic model
                </Typography>

                {tablesStepLoading ? (
                  <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                    <CircularProgress aria-label="Loading tables" />
                  </Box>
                ) : activeTablesBySchema.size === 0 ? (
                  sourceType === 'import' ? (
                    <Alert severity="info">No tables found in the selected import.</Alert>
                  ) : discoveryError ? (
                    // The error alert above says what happened; no empty state on top of it.
                    <Box sx={{ display: 'flex', justifyContent: { xs: 'stretch', sm: 'flex-start' } }}>
                      <Button
                        variant="outlined"
                        onClick={handleRetryDiscovery}
                        sx={{ minHeight: { xs: 44, sm: 'auto' }, width: { xs: '100%', sm: 'auto' } }}
                      >
                        Try again
                      </Button>
                    </Box>
                  ) : schemas.length === 0 ? (
                    <EmptyState
                      title={`No ${schemaTerm}s visible in ${selectedDatabase}`}
                      body={noSchemasBody}
                      action={retryDiscoveryAction}
                    />
                  ) : (
                    <EmptyState
                      title={`No ${fileStore ? 'tables' : 'tables or views'} in ${selectedDatabase}`}
                      body={noTablesBody}
                      action={retryDiscoveryAction}
                    />
                  )
                ) : (
                  <Box>
                    <Box sx={{ mb: 2, p: 2, bgcolor: 'background.default', borderRadius: 1 }}>
                      <Typography variant="body2" fontWeight="medium">
                        Selected: {selectedTables.length} table(s)
                        {sourceType === 'connection' && (
                          <>
                            {' '}across {new Set(selectedTables.map((t) => t.split('.')[0])).size}{' '}
                            {schemaLabel.toLowerCase()}(s)
                          </>
                        )}
                      </Typography>
                    </Box>

                    <TextField
                      fullWidth
                      size="small"
                      type="search"
                      label="Search tables"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      helperText={tableSearch.trim() ? 'Select All selects the tables that match the search.' : undefined}
                      sx={{ mb: 2, '& .MuiInputBase-root': { minHeight: 44 } }}
                      InputProps={{
                        startAdornment: (
                          <InputAdornment position="start">
                            <SearchIcon fontSize="small" aria-hidden />
                          </InputAdornment>
                        ),
                      }}
                    />

                    {visibleTablesBySchema.size === 0 && (
                      <Alert severity="info" sx={{ mb: 2 }}>
                        {`No table matches “${tableSearch.trim()}”.`}
                      </Alert>
                    )}

                    <Box sx={{ maxHeight: 500, overflow: 'auto' }}>
                      {Array.from(visibleTablesBySchema.entries()).map(([schemaName, schemaTables]) => (
                        <Box key={schemaName} sx={{ mb: 2 }}>
                          <Card variant="outlined">
                            <CardContent>
                              <Box
                                sx={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  mb: 1,
                                }}
                              >
                                {sourceType === 'import' ? (
                                  <Typography variant="subtitle1" fontWeight="medium">
                                    Tables
                                  </Typography>
                                ) : (
                                  <Typography variant="subtitle1" fontWeight="medium">
                                    {schemaLabel}: {schemaName}
                                  </Typography>
                                )}
                                <Button
                                  size="small"
                                  onClick={() => handleSelectAllSchema(schemaName)}
                                >
                                  {isSchemaFullySelected(schemaName) ? 'Deselect All' : 'Select All'}
                                </Button>
                              </Box>
                              <Divider sx={{ mb: 1 }} />
                              <List dense disablePadding>
                                {schemaTables.map((table) => {
                                  const tableKey = `${table.schema}.${table.name}`;
                                  const isSelected = selectedTables.includes(tableKey);
                                  return (
                                    <ListItem key={tableKey} disablePadding>
                                      <ListItemButton
                                        onClick={() => handleToggleTable(tableKey)}
                                        dense
                                      >
                                        <ListItemIcon>
                                          <Checkbox
                                            edge="start"
                                            checked={isSelected}
                                            tabIndex={-1}
                                            disableRipple
                                          />
                                        </ListItemIcon>
                                        <ListItemText
                                          primary={table.name}
                                          secondary={
                                            <Box
                                              sx={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 0.5,
                                              }}
                                            >
                                              <Chip label={table.type} size="small" />
                                              {table.rowCountEstimate !== undefined && (
                                                <Typography variant="caption" color="text.secondary">
                                                  ~{table.rowCountEstimate.toLocaleString()} rows
                                                </Typography>
                                              )}
                                            </Box>
                                          }
                                        />
                                      </ListItemButton>
                                    </ListItem>
                                  );
                                })}
                              </List>
                            </CardContent>
                          </Card>
                        </Box>
                      ))}
                    </Box>
                  </Box>
                )}
              </Box>
            )}

            {/* Generate Model step */}
            {isGenerateStep && (
              <Box>
                {runId ? (
                  <Box>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                      <Typography variant="body2" color="text.secondary">
                        {sourceType === 'import'
                          ? `${selectedImport?.name} • ${selectedTables.length} tables`
                          : `${selectedConnection?.name} • ${selectedDatabase} • ${selectedTables.length} tables`}
                      </Typography>
                    </Box>
                    <AgentLog runId={runId} onRetry={handleRetry} onExit={handleExit} />
                  </Box>
                ) : (
                  <>
                    <Typography variant="h6" gutterBottom>
                      Review and Generate
                    </Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                      Review your selections and start the semantic model generation
                    </Typography>

                    <Card variant="outlined" sx={{ mb: 3 }}>
                      <CardContent>
                        {sourceType === 'import' ? (
                          <>
                            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
                              Data Import
                            </Typography>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                              <Typography variant="body1">{selectedImport?.name}</Typography>
                              <Chip label={selectedImport?.sourceFileType?.toUpperCase()} size="small" />
                            </Box>
                          </>
                        ) : (
                          <>
                            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
                              Connection
                            </Typography>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                              <Typography variant="body1">{selectedConnection?.name}</Typography>
                              <Chip label={selectedConnection?.dbType} size="small" />
                            </Box>
                            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
                              {dbLabel}
                            </Typography>
                            <Typography variant="body1" sx={{ mb: 2 }}>
                              {selectedDatabase}
                            </Typography>
                          </>
                        )}

                        <Typography variant="subtitle2" color="text.secondary" gutterBottom>
                          Selection Summary
                        </Typography>
                        <Box>
                          {sourceType === 'connection' && (
                            <Typography variant="body2">
                              • {new Set(selectedTables.map((t) => t.split('.')[0])).size} {schemaLabel.toLowerCase()}(s)
                            </Typography>
                          )}
                          <Typography variant="body2">• {selectedTables.length} table(s)</Typography>
                        </Box>
                      </CardContent>
                    </Card>

                    <TextField
                      fullWidth
                      required
                      label="Model Name"
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      placeholder="e.g., Sales Analytics, HR Database Model"
                      helperText="Give your semantic model a descriptive name"
                      sx={{ mb: 2 }}
                    />

                    <TextField
                      fullWidth
                      multiline
                      minRows={3}
                      maxRows={6}
                      label="Generation context (optional)"
                      value={modelInstructions}
                      onChange={(e) => setModelInstructions(e.target.value)}
                      placeholder="Business domain, audience, glossary, naming conventions, what to ignore"
                      helperText="Saved as the model's generation context: every AI run and suggestion on this model reads it. You can read and edit it later with the model's Context button."
                      sx={{ mb: 3 }}
                    />

                    <Button
                      variant="contained"
                      size="large"
                      startIcon={isStarting ? <CircularProgress size={20} /> : <PlayArrowIcon />}
                      onClick={handleStartAgent}
                      disabled={isStarting || modelName.trim().length === 0}
                      fullWidth
                    >
                      {isStarting ? 'Starting Agent...' : 'Start Agent'}
                    </Button>
                  </>
                )}
              </Box>
            )}

            {/* Navigation buttons */}
            <Box
              sx={{
                display: 'flex',
                flexDirection: { xs: 'column-reverse', sm: 'row' },
                justifyContent: 'space-between',
                gap: 1,
                mt: 4,
              }}
            >
              <Button
                startIcon={<ArrowBackIcon />}
                onClick={handleBack}
                disabled={activeStep === 0 || runId !== null}
                sx={{ minHeight: { xs: 44, sm: 'auto' } }}
              >
                Back
              </Button>
              {activeStep < wizardSteps.length - 1 && (
                <Button
                  endIcon={<ArrowForwardIcon />}
                  variant="contained"
                  onClick={handleNext}
                  disabled={!canProceed() || runId !== null}
                  sx={{ minHeight: { xs: 44, sm: 'auto' } }}
                >
                  Next
                </Button>
              )}
            </Box>
          </Paper>
    </PageContainer>
  );
}
