import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Box,
  Paper,
  Typography,
  Tabs,
  Tab,
  CircularProgress,
  Chip,
  Card,
  CardContent,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Divider,
  Snackbar,
  Alert,
} from '@mui/material';
import { Delete as DeleteIcon, FileDownload as DownloadIcon } from '@mui/icons-material';
import { getSemanticModel, exportSemanticModelYaml, deleteSemanticModel } from '../services/api';
import type { SemanticModel } from '../types';
import { usePermissions } from '../hooks/usePermissions';
import { ModelViewer } from '../components/semantic-models/ModelViewer';
import { YamlEditor } from '../components/semantic-models/YamlEditor';
import { CardSkeleton, ErrorBanner, PageContainer, PageHeader, StatusChip, useConfirm } from '../ui';
import * as jsYaml from 'js-yaml';

const BACK = { to: '/semantic-models', label: 'Semantic models' };

/** Saves text as a file through a temporary object URL. */
function downloadText(text: string, fileName: string) {
  const blob = new Blob([text], { type: 'text/yaml' });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(url);
}

interface TabPanelProps {
  children?: React.ReactNode;
  index: number;
  value: number;
}

function TabPanel({ children, value, index, ...other }: TabPanelProps) {
  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`tabpanel-${index}`}
      aria-labelledby={`tab-${index}`}
      {...other}
    >
      {value === index && <Box sx={{ py: 3 }}>{children}</Box>}
    </div>
  );
}

export default function SemanticModelDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [model, setModel] = useState<SemanticModel | null>(null);
  const [yaml, setYaml] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingYaml, setIsLoadingYaml] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>({
    open: false,
    message: '',
    severity: 'success',
  });
  const confirm = useConfirm();
  const { hasPermission } = usePermissions();
  const canDelete = hasPermission('semantic_models:delete');

  const handleYamlSave = useCallback((updatedModel: any, _validation?: { fixedIssues: string[]; warnings: string[] }) => {
    setModel(updatedModel);
    // Regenerate YAML from the updated model so editor reflects auto-fixes
    if (updatedModel.model) {
      try {
        setYaml(jsYaml.dump(updatedModel.model, { indent: 2, lineWidth: 120, noRefs: true }));
      } catch {
        // If YAML generation fails, clear it so it re-fetches on next tab switch
        setYaml('');
      }
    }
  }, []);

  useEffect(() => {
    if (!id) return;

    const fetchModel = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const result = await getSemanticModel(id);
        setModel(result);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load semantic model');
      } finally {
        setIsLoading(false);
      }
    };

    fetchModel();
  }, [id, reloadKey]);

  useEffect(() => {
    if (!id || activeTab !== 4) return; // YAML tab is index 4

    const fetchYaml = async () => {
      if (yaml) return; // Already loaded
      setIsLoadingYaml(true);
      try {
        const result = await exportSemanticModelYaml(id);
        setYaml(result.yaml);
      } catch (err) {
        console.error('Failed to load YAML:', err);
      } finally {
        setIsLoadingYaml(false);
      }
    };

    fetchYaml();
  }, [id, activeTab, yaml]);

  const handleTabChange = (_event: React.SyntheticEvent, newValue: number) => {
    setActiveTab(newValue);
  };

  const handleExport = async () => {
    if (!model) return;
    try {
      const result = yaml ? { yaml } : await exportSemanticModelYaml(model.id);
      downloadText(result.yaml, `${model.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.yaml`);
      setSnackbar({ open: true, message: 'YAML exported successfully', severity: 'success' });
    } catch (err) {
      setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Failed to export YAML', severity: 'error' });
    }
  };

  const handleDelete = async () => {
    if (!model) return;
    const ok = await confirm({
      title: 'Delete semantic model',
      body: `Delete "${model.name}"? Ontologies built from it stop working. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteSemanticModel(model.id);
      navigate('/semantic-models');
    } catch (err) {
      setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Failed to delete semantic model', severity: 'error' });
    }
  };

  if (isLoading) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Semantic model" back={BACK} />
        <CardSkeleton rows={2} />
      </PageContainer>
    );
  }

  if (error || !model) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Semantic model" back={BACK} />
        <ErrorBanner error={error || 'Semantic model not found'} onRetry={error ? () => setReloadKey((k) => k + 1) : undefined} />
      </PageContainer>
    );
  }

  const modelData = model.model as any;
  const osiDef = modelData?.semantic_model?.[0];
  const relationships = osiDef?.relationships || [];
  const metrics = osiDef?.metrics || [];

  return (
    <PageContainer width="wide">
      <PageHeader
        title={model.name}
        subtitle={model.description || undefined}
        back={BACK}
        actions={[
          { key: 'export', label: 'Export YAML', Icon: DownloadIcon, onClick: handleExport, disabled: !model.model },
          { key: 'delete', label: 'Delete', Icon: DeleteIcon, color: 'error', onClick: handleDelete, hidden: !canDelete },
        ]}
      >
        <StatusChip status={model.status} />
      </PageHeader>

      <Paper>
        <Tabs
          value={activeTab}
          onChange={handleTabChange}
          variant="scrollable"
          allowScrollButtonsMobile
          sx={{ borderBottom: 1, borderColor: 'divider' }}
        >
          <Tab label="Overview" />
          <Tab label="Datasets" />
          <Tab label="Relationships" />
          <Tab label="Metrics" />
          <Tab label="YAML" />
        </Tabs>

        <TabPanel value={activeTab} index={0}>
          <Box sx={{ px: { xs: 2, sm: 3 } }}>
            <Card variant="outlined" sx={{ mb: 3 }}>
              <CardContent>
                <Typography variant="subtitle2" color="text.secondary" gutterBottom>
                  Connection
                </Typography>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                  <Typography variant="body1">{model.connection?.name || 'Unknown'}</Typography>
                  <Chip label={model.connection?.dbType || 'N/A'} size="small" />
                </Box>

                <Typography variant="subtitle2" color="text.secondary" gutterBottom>
                  Database
                </Typography>
                <Typography variant="body1" sx={{ mb: 2 }}>
                  {model.databaseName}
                </Typography>

                <Divider sx={{ my: 2 }} />

                <Typography variant="subtitle2" color="text.secondary" gutterBottom>
                  Model Statistics
                </Typography>
                <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 2 }}>
                  <Box>
                    <Typography variant="body2" color="text.secondary">
                      Tables
                    </Typography>
                    <Typography variant="h6">{model.tableCount}</Typography>
                  </Box>
                  <Box>
                    <Typography variant="body2" color="text.secondary">
                      Fields
                    </Typography>
                    <Typography variant="h6">{model.fieldCount}</Typography>
                  </Box>
                  <Box>
                    <Typography variant="body2" color="text.secondary">
                      Relationships
                    </Typography>
                    <Typography variant="h6">{model.relationshipCount}</Typography>
                  </Box>
                  <Box>
                    <Typography variant="body2" color="text.secondary">
                      Metrics
                    </Typography>
                    <Typography variant="h6">{model.metricCount}</Typography>
                  </Box>
                </Box>

                <Divider sx={{ my: 2 }} />

                <Typography variant="subtitle2" color="text.secondary" gutterBottom>
                  Timestamps
                </Typography>
                <Typography variant="body2">
                  Created: {new Date(model.createdAt).toLocaleString()}
                </Typography>
                <Typography variant="body2">
                  Updated: {new Date(model.updatedAt).toLocaleString()}
                </Typography>
                <Typography variant="body2">Version: {model.modelVersion}</Typography>
              </CardContent>
            </Card>
          </Box>
        </TabPanel>

        <TabPanel value={activeTab} index={1}>
          <Box sx={{ px: { xs: 2, sm: 3 } }}>
            <ModelViewer model={osiDef || {}} />
          </Box>
        </TabPanel>

        <TabPanel value={activeTab} index={2}>
          <Box sx={{ px: { xs: 2, sm: 3 } }}>
            {relationships.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                No relationships defined in this model.
              </Typography>
            ) : (
              <TableContainer>
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableCell>Name</TableCell>
                      <TableCell>Type</TableCell>
                      <TableCell>From Dataset</TableCell>
                      <TableCell>From Columns</TableCell>
                      <TableCell>To Dataset</TableCell>
                      <TableCell>To Columns</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {relationships.map((rel: any, index: number) => {
                      const fromCols = rel.from_columns || rel.fromColumns
                        || rel.join?.map((j: any) => j.from_field || j.fromField) || [];
                      const toCols = rel.to_columns || rel.toColumns
                        || rel.join?.map((j: any) => j.to_field || j.toField) || [];
                      return (
                        <TableRow key={index}>
                          <TableCell>{rel.name || rel.constraintName || '-'}</TableCell>
                          <TableCell>{rel.type ? <Chip label={rel.type} size="small" /> : '-'}</TableCell>
                          <TableCell>{rel.from || rel.from_dataset || rel.fromTable || '-'}</TableCell>
                          <TableCell>{fromCols.join(', ') || '-'}</TableCell>
                          <TableCell>{rel.to || rel.to_dataset || rel.toTable || '-'}</TableCell>
                          <TableCell>{toCols.join(', ') || '-'}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </Box>
        </TabPanel>

        <TabPanel value={activeTab} index={3}>
          <Box sx={{ px: { xs: 2, sm: 3 } }}>
            {metrics.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                No metrics defined in this model.
              </Typography>
            ) : (
              <TableContainer>
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableCell>Name</TableCell>
                      <TableCell>Expression</TableCell>
                      <TableCell>Description</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {metrics.map((metric: any, index: number) => (
                      <TableRow key={index}>
                        <TableCell>{metric.name || '-'}</TableCell>
                        <TableCell>
                          <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.875rem' }}>
                            {metric.expression?.dialects?.[0]?.expression || '-'}
                          </Typography>
                        </TableCell>
                        <TableCell>{metric.description || '-'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </Box>
        </TabPanel>

        <TabPanel value={activeTab} index={4}>
          <Box sx={{ px: { xs: 2, sm: 3 } }}>
            {isLoadingYaml ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                <CircularProgress />
              </Box>
            ) : (
              <YamlEditor
                initialYaml={yaml}
                fileName={`${model.name.replace(/\s+/g, '-')}.yaml`}
                modelId={model.id}
                onSaveSuccess={handleYamlSave}
              />
            )}
          </Box>
        </TabPanel>
      </Paper>

      <Snackbar
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={() => setSnackbar((s) => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert onClose={() => setSnackbar((s) => ({ ...s, open: false }))} severity={snackbar.severity} sx={{ width: '100%' }}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </PageContainer>
  );
}
