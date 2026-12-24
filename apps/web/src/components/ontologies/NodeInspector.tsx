import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Drawer,
  Box,
  Typography,
  IconButton,
  Divider,
  Paper,
  useTheme,
  Chip,
  CircularProgress,
  List,
  ListItemButton,
  ListItemText,
} from '@mui/material';
import { ArrowBack as BackIcon, Close as CloseIcon } from '@mui/icons-material';
import CodeMirror from '@uiw/react-codemirror';
import { yaml } from '@codemirror/lang-yaml';
import type { GraphNode, OntologyGraph } from '../../types';
import { datasetSources, fieldsByDataset, hasSeveralSources, relatedDatasets } from './graph/graphModel';
import type { RelatedDataset } from './graph/graphModel';
import type { MetricGroupSelection } from './OntologyGraph';
import { ErrorBanner } from '../../ui';

interface NodeInspectorProps {
  node: GraphNode | null;
  open: boolean;
  onClose: () => void;
  /** The whole graph: lets a dataset list its fields (each opens the field). */
  graph?: OntologyGraph | null;
  /** A metric group: the inspector lists its metrics (each opens the metric). */
  group?: MetricGroupSelection | null;
  /** "Related datasets": select (and centre) that dataset in the graph. */
  onSelectNode?: (node: GraphNode) => void;
  /** Open this field of the dataset `node`, as soon as its fields are there. */
  fieldName?: string | null;
  /** The details of the node are loaded on demand (#698): still loading, failed, or cut by a limit. */
  detail?: { loading: boolean; error: string | null; onRetry: () => void; truncated: boolean };
  /** The connection's name for a source key (#648); the key itself without it. */
  connectionName?: (sourceKey: string) => string;
}

/**
 * The inspector of the Physical view. A dataset lists its fields; a metric
 * group lists its metrics; a row opens that node, with a back action. A node
 * is read from `graph` again when its details arrive.
 */
export function NodeInspector({ node: rootNode, open, onClose, graph, group, onSelectNode, fieldName, detail, connectionName }: NodeInspectorProps) {
  const [stack, setStack] = useState<GraphNode[]>([]);
  /** The node whose named field was opened. */
  const openedField = useRef<GraphNode | null>(null);
  useEffect(() => {
    setStack([]);
    openedField.current = null;
  }, [rootNode, group]);
  const picked = stack.length > 0 ? stack[stack.length - 1] : rootNode;
  const node = useMemo(() => (picked && graph?.nodes?.find((n) => n.id === picked.id)) || picked, [graph, picked]);
  // A field found by the search: opened once, over its dataset ("Back" shows the dataset).
  useEffect(() => {
    if (!fieldName || !rootNode || !graph || openedField.current === rootNode) return;
    const field = fieldsByDataset(graph).get(rootNode.id)?.find((f) => f.name === fieldName);
    if (!field) return;
    openedField.current = rootNode;
    setStack([field.node]);
  }, [fieldName, rootNode, graph]);
  const fields = useMemo(() => (graph && node?.label === 'Dataset' ? (fieldsByDataset(graph).get(node.id) ?? []) : []), [graph, node]);
  const related = useMemo(() => (graph && node?.label === 'Dataset' ? relatedDatasets(graph, node.id) : []), [graph, node]);
  // Named only when the datasets are on several connections; an older graph does not say.
  const sources = useMemo(() => datasetSources(graph), [graph]);
  const sourceKey = node?.label === 'Dataset' && hasSeveralSources(sources) ? sources.get(node.name) : undefined;
  const back = stack.length > 0 ? () => setStack((s) => s.slice(0, -1)) : undefined;

  if (!node && group) {
    return (
      <Drawer anchor="right" open={open} onClose={onClose} PaperProps={{ sx: { width: { xs: '100%', sm: 500 }, p: 3 } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Chip label="Metrics" color="info" size="small" />
            <Typography variant="h6">{group.title}</Typography>
          </Box>
          <IconButton onClick={onClose} edge="end" aria-label="Close">
            <CloseIcon />
          </IconButton>
        </Box>
        {group.dataset && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            Metrics that use only {(group.dataset.properties.label as string) || group.dataset.name}
          </Typography>
        )}
        <List aria-label="Metrics in this group">
          {group.metrics.map((m) => (
            <ListItemButton key={m.id} onClick={() => setStack([m])}>
              <ListItemText primary={(m.properties.label as string) || m.name} secondary={m.name} />
            </ListItemButton>
          ))}
        </List>
      </Drawer>
    );
  }

  if (!node) return null;
  return (
    <NodeDetails
      node={node}
      open={open}
      onClose={onClose}
      onBack={back}
      fields={fields}
      onOpenField={(f) => setStack((s) => [...s, f])}
      related={related}
      onSelectRelated={onSelectNode}
      detail={detail}
      connection={sourceKey ? (connectionName?.(sourceKey) ?? sourceKey) : null}
    />
  );
}

function NodeDetails({
  node,
  open,
  onClose,
  onBack,
  fields,
  onOpenField,
  related = [],
  onSelectRelated,
  detail,
  connection = null,
}: {
  node: GraphNode;
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
  fields: ReturnType<typeof fieldsByDataset> extends Map<string, infer T> ? T : never;
  onOpenField: (field: GraphNode) => void;
  related?: RelatedDataset[];
  onSelectRelated?: (node: GraphNode) => void;
  detail?: NodeInspectorProps['detail'];
  /** The connection a dataset is on; null when there is only one. */
  connection?: string | null;
}) {
  const theme = useTheme();

  const isDataset = node.label === 'Dataset';
  const isMetric = node.label === 'Metric';

  // Helper to safely convert unknown to string
  const asString = (value: unknown): string => String(value ?? '');

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      PaperProps={{
        sx: { width: { xs: '100%', sm: 500 }, p: 3 },
      }}
    >
      {/* Header */}
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          {onBack && (
            <IconButton onClick={onBack} edge="start" aria-label="Back">
              <BackIcon />
            </IconButton>
          )}
          <Chip
            label={node.label}
            color={isDataset ? 'primary' : isMetric ? 'info' : 'success'}
            size="small"
          />
          <Typography variant="h6">
            {(node.properties.label as string) || node.name}
          </Typography>
        </Box>
        <IconButton onClick={onClose} edge="end" aria-label="Close">
          <CloseIcon />
        </IconButton>
      </Box>

      <Divider sx={{ mb: 3 }} />

      <ErrorBanner error={detail?.error ?? null} onRetry={detail?.onRetry} />
      {detail?.loading && (
        <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 2 }}>
          <CircularProgress size={18} aria-hidden />
          <Typography variant="body2" color="text.secondary">
            Loading the details
          </Typography>
        </Box>
      )}
      {detail?.truncated && isDataset && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          This dataset is very large: only a part of its fields, relationships and metrics was loaded. Some fields or join columns are missing here.
        </Typography>
      )}

      <Box sx={{ mb: 3 }}>
        <Typography variant="subtitle1" gutterBottom sx={{ fontWeight: 600 }}>
          Properties
        </Typography>
        <Box sx={{ display: 'flex', flexDirection: 'column' as const, gap: 2 }}>
          {isMetric ? (
            <MetricProperties node={node} />
          ) : isDataset ? (
            <>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  Name
                </Typography>
                <Typography variant="body2">
                  {asString(node.properties.name || node.name)}
                </Typography>
              </Box>
              {node.properties.label ? (
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Label
                  </Typography>
                  <Typography variant="body2">
                    {asString(node.properties.label)}
                  </Typography>
                </Box>
              ) : null}
              {connection ? (
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Connection
                  </Typography>
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {connection}
                  </Typography>
                </Box>
              ) : null}
              {node.properties.source ? (
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Source
                  </Typography>
                  <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.875rem' }}>
                    {asString(node.properties.source)}
                  </Typography>
                </Box>
              ) : null}
              {node.properties.description ? (
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Description
                  </Typography>
                  <Typography variant="body2">
                    {asString(node.properties.description)}
                  </Typography>
                </Box>
              ) : null}
            </>
          ) : (
            <>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  Field Name
                </Typography>
                <Typography variant="body2">
                  {asString(node.properties.name || node.name)}
                </Typography>
              </Box>
              {node.properties.datasetName ? (
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Dataset
                  </Typography>
                  <Typography variant="body2">
                    {asString(node.properties.datasetName)}
                  </Typography>
                </Box>
              ) : null}
              {node.properties.expression ? (
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Expression
                  </Typography>
                  <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.875rem' }}>
                    {asString(node.properties.expression)}
                  </Typography>
                </Box>
              ) : null}
              {node.properties.label ? (
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Label
                  </Typography>
                  <Typography variant="body2">
                    {asString(node.properties.label)}
                  </Typography>
                </Box>
              ) : null}
              {node.properties.description ? (
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Description
                  </Typography>
                  <Typography variant="body2">
                    {asString(node.properties.description)}
                  </Typography>
                </Box>
              ) : null}
            </>
          )}
        </Box>
      </Box>

      {isDataset && fields.length > 0 ? (
        <Box sx={{ mb: 3 }}>
          <Typography variant="subtitle1" gutterBottom sx={{ fontWeight: 600 }}>
            Fields
          </Typography>
          <List dense aria-label="Fields" disablePadding>
            {fields.map((f) => (
              <ListItemButton key={f.node.id} onClick={() => onOpenField(f.node)}>
                <ListItemText
                  primary={
                    <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Box component="span" sx={{ fontFamily: 'monospace' }}>
                        {f.name}
                      </Box>
                      {f.isKey && <Chip label="Key" size="small" variant="outlined" />}
                      {f.isTime && <Chip label="Time" size="small" variant="outlined" />}
                    </Box>
                  }
                  secondary={typeof f.node.properties.label === 'string' ? f.node.properties.label : undefined}
                />
              </ListItemButton>
            ))}
          </List>
        </Box>
      ) : null}

      {isDataset && related.length > 0 ? (
        <Box sx={{ mb: 3 }}>
          <Typography variant="subtitle1" gutterBottom sx={{ fontWeight: 600 }}>
            Related datasets
          </Typography>
          <List dense aria-label="Related datasets" disablePadding>
            {related.map((r) => (
              <ListItemButton key={`${r.edgeId}:${r.node.id}`} onClick={() => onSelectRelated?.(r.node)} disabled={!onSelectRelated}>
                <ListItemText
                  primary={r.displayLabel}
                  secondary={
                    r.join || r.crossSource ? (
                      <>
                        {r.join ? <Box component="span" sx={{ fontFamily: 'monospace' }}>{r.join}</Box> : null}
                        {r.crossSource ? <Box component="span" sx={{ display: 'block' }}>Links two connections</Box> : null}
                      </>
                    ) : undefined
                  }
                />
              </ListItemButton>
            ))}
          </List>
        </Box>
      ) : null}

      {node.properties.yaml ? (
        <Box>
          <Typography variant="subtitle1" gutterBottom sx={{ fontWeight: 600 }}>
            YAML Definition
          </Typography>
          <Paper
            sx={{
              bgcolor: theme.palette.mode === 'dark' ? theme.palette.grey[900] : theme.palette.grey[100],
              overflow: 'hidden',
            }}
          >
            <CodeMirror
              value={asString(node.properties.yaml)}
              height="400px"
              extensions={[yaml()]}
              theme={theme.palette.mode === 'dark' ? 'dark' : 'light'}
              readOnly={true}
              basicSetup={{
                lineNumbers: true,
                foldGutter: true,
                highlightActiveLineGutter: false,
                highlightActiveLine: false,
              }}
            />
          </Paper>
        </Box>
      ) : null}
    </Drawer>
  );
}

function parseExpressions(value: unknown): Array<[string, string]> {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return Object.entries(parsed).map(([dialect, expression]) => [dialect, String(expression ?? '')]);
  } catch {
    return [];
  }
}

/** The properties of a Metric node: description, expression per dialect, synonyms. */
function MetricProperties({ node }: { node: GraphNode }) {
  const expressions = parseExpressions(node.properties.expressions);
  const synonyms = Array.isArray(node.properties.synonyms) ? (node.properties.synonyms as unknown[]).map(String) : [];
  const description = typeof node.properties.description === 'string' ? node.properties.description : '';
  const aiContext = typeof node.properties.aiContext === 'string' ? node.properties.aiContext : '';

  return (
    <>
      <Box>
        <Typography variant="caption" color="text.secondary">
          Metric Name
        </Typography>
        <Typography variant="body2">{node.name}</Typography>
      </Box>
      {description ? (
        <Box>
          <Typography variant="caption" color="text.secondary">
            Description
          </Typography>
          <Typography variant="body2">{description}</Typography>
        </Box>
      ) : null}
      {expressions.map(([dialect, expression]) => (
        <Box key={dialect}>
          <Typography variant="caption" color="text.secondary">
            Expression ({dialect})
          </Typography>
          <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.875rem', wordBreak: 'break-word' }}>
            {expression}
          </Typography>
        </Box>
      ))}
      {synonyms.length > 0 ? (
        <Box>
          <Typography variant="caption" color="text.secondary">
            Synonyms
          </Typography>
          <Typography variant="body2">{synonyms.join(', ')}</Typography>
        </Box>
      ) : null}
      {aiContext ? (
        <Box>
          <Typography variant="caption" color="text.secondary">
            AI Context
          </Typography>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
            {aiContext}
          </Typography>
        </Box>
      ) : null}
      {node.properties.unresolved === true ? (
        <Box>
          <Chip label="Datasets not resolved from the expression" color="warning" size="small" variant="outlined" />
        </Box>
      ) : null}
    </>
  );
}
