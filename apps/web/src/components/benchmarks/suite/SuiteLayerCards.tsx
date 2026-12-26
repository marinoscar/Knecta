// The four layers of an installed suite (issue #251, docs/specs/BENCHMARKS.md §5):
// Data (fixed; Reload data), Semantic model (editable in the existing editor),
// Ontology (status, counts, availability in the Data Agent, out of date with
// Rebuild, Open ontology) and Questions (fixed; View questions). One column on
// a phone, two to `lg`, four from `lg`.
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import ListAltOutlinedIcon from '@mui/icons-material/ListAltOutlined';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import RefreshIcon from '@mui/icons-material/Refresh';
import SyncIcon from '@mui/icons-material/Sync';
import { Alert, Box, Button, FormControlLabel, Paper, Stack, Switch, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { Ontology, SemanticModel } from '../../../types';
import type { BenchmarkSuiteDetail } from '../../../types/benchmarks';
import { JobStatusCompact, StatusChip, RelativeTime, toValidDate } from '../../../ui';
import { ontologyJobStatus } from '../../ontologies/ontologyJobStatus';
import { isBuildRunning, listLine, rebuildLabel } from '../../ontologies/build/buildText';
import { isOntologyDeleting } from '../../ontologies/deletion/deletionText';

const BUTTON_SX = { minHeight: { xs: 44, sm: 'auto' } } as const;
const fmt = (n: number) => n.toLocaleString('en-US');

function LayerCard({ title, chip, children, actions }: { title: string; chip: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <Paper
      variant="outlined"
      component="section"
      aria-label={`${title} layer`}
      sx={{ p: 2, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}
    >
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        {/* h2: the cards are the first sections under the page title (h1), so an h3 would skip a level. */}
        <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        {chip}
      </Stack>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, minWidth: 0 }}>{children}</Box>
      {actions && (
        <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 'auto', pt: 1, flexWrap: 'wrap' }}>
          {actions}
        </Stack>
      )}
    </Paper>
  );
}

function Line({ children }: { children: ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
      {children}
    </Typography>
  );
}

/** "the semantic model changed after the last build" / "the last build did not record its model". */
export function outOfDateText(reason: 'model_changed' | 'build_not_recorded'): string {
  return reason === 'model_changed'
    ? 'Ontology out of date: the semantic model changed after the last build. Rebuild it before you run a benchmark.'
    : 'Ontology out of date: the last build did not record its semantic model. Rebuild it before you run a benchmark.';
}

export interface SuiteLayerCardsProps {
  suite: BenchmarkSuiteDetail;
  model: SemanticModel | null;
  ontology: Ontology | null;
  /** `benchmarks:run` and `ontologies:write`: Reload data. */
  canOperate: boolean;
  /** `ontologies:write`: Rebuild and the availability switch. */
  canWriteOntology: boolean;
  /** `semantic_models:read`: the link to the editor. */
  canOpenModel: boolean;
  /** `ontologies:read`: Open ontology. */
  canOpenOntology: boolean;
  /** Why Reload data is unavailable (a benchmark is live, the suite is busy); null when it is available. */
  operationBlocked: string | null;
  rebuilding: boolean;
  togglingAvailability: boolean;
  onReloadData: () => void;
  onRebuild: () => void;
  onAvailabilityChange: (enabled: boolean) => void;
  onViewQuestions: () => void;
}

export function SuiteLayerCards(props: SuiteLayerCardsProps) {
  const { suite, model, ontology, operationBlocked } = props;
  const { counts } = suite;
  const semantics = suite.semantics;
  const modified = semantics?.state === 'modified';
  const changeCount = semantics?.changeCount ?? 0;
  const ont = suite.ontology;
  const modelId = suite.layers.semanticModel.id;
  const categoryCount = Object.keys(suite.categories ?? {}).length || counts.categories;
  const vi = suite.valueIndex;
  const sources = suite.sources ?? [];
  /** A build that runs, failed or lost a part: its progress or outcome takes the place of the chip. */
  const build = ontology?.build;
  /** Being deleted from the Ontologies page: no rebuild, no switch. */
  const deleting = ontology ? isOntologyDeleting(ontology) : ont?.status === 'deleting';
  const showBuild = deleting ? ontology !== null : Boolean(build && listLine(build));
  const canRebuild = !deleting && (Boolean(ont?.outOfDate) || ontology?.status === 'failed' || props.rebuilding);

  return (
    <Box
      sx={{
        display: 'grid',
        gap: 2,
        gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' },
      }}
    >
      <LayerCard
        title="Data"
        chip={<StatusChip status="ready" label="Installed" />}
        actions={
          props.canOperate ? (
            <Button variant="outlined" startIcon={<RefreshIcon />} onClick={props.onReloadData} disabled={operationBlocked !== null} sx={BUTTON_SX}>
              Reload data
            </Button>
          ) : undefined
        }
      >
        <Line>
          {fmt(counts.tables)} tables · {fmt(counts.rows)} rows
        </Line>
        {sources.length > 0 ? (
          <>
            <Line>{sources.length} connections on the Knecta PostgreSQL server, each read through a read-only role:</Line>
            <Box component="ul" aria-label="Connections" sx={{ m: 0, pl: 2.5 }}>
              {sources.map((s) => (
                <Typography key={s.key} component="li" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>
                    {s.title}
                  </Box>
                  {`: ${fmt(s.tables)} ${s.tables === 1 ? 'table' : 'tables'}, database ${s.databaseName ?? 'not recorded'}`}
                </Typography>
              ))}
            </Box>
          </>
        ) : (
          <Line>
            Database {suite.layers.data.databaseName ?? suite.install?.databaseName ?? 'not recorded'} on the Knecta PostgreSQL server, read through
            a read-only role.
          </Line>
        )}
        <Line>Fixed: the data is the ground truth of the reference answers.</Line>
      </LayerCard>

      <LayerCard
        title="Semantic model"
        chip={
          semantics ? (
            <StatusChip status={modified ? 'partial' : 'ready'} label={modified ? `Modified · ${changeCount} ${changeCount === 1 ? 'change' : 'changes'}` : 'Factory'} />
          ) : (
            <StatusChip status="draft" label="Not created" />
          )
        }
        actions={
          modelId && props.canOpenModel ? (
            <Button component={RouterLink} to={`/semantic-models/${encodeURIComponent(modelId)}`} variant="outlined" startIcon={<EditOutlinedIcon />} sx={BUTTON_SX}>
              Edit semantic model
            </Button>
          ) : undefined
        }
      >
        <Line>
          {fmt(model?.tableCount ?? counts.datasets)} datasets · {fmt(model?.relationshipCount ?? counts.relationships)} relationships ·{' '}
          {fmt(model?.metricCount ?? counts.metrics)} metrics
        </Line>
        {model && <Line>Last saved {toValidDate(model.updatedAt) ? <RelativeTime value={model.updatedAt} /> : 'at an unknown time'}.</Line>}
        <Line>Editable in the semantic model editor. Benchmarks record whether they ran on factory or modified semantics.</Line>
      </LayerCard>

      <LayerCard
        title="Ontology"
        chip={showBuild ? null : ont ? <StatusChip status={ont.status} label={`${ont.status.charAt(0).toUpperCase()}${ont.status.slice(1)}`} /> : <StatusChip status="draft" label="Not created" />}
        actions={
          ont ? (
            <>
              {canRebuild && props.canWriteOntology && (
                <Button variant="contained" startIcon={<SyncIcon />} onClick={props.onRebuild} disabled={props.rebuilding || operationBlocked !== null} sx={BUTTON_SX}>
                  {rebuildLabel(build, props.rebuilding ? 'rebuild' : null)}
                </Button>
              )}
              {props.canOpenOntology && (
                <Button component={RouterLink} to={`/ontologies/${encodeURIComponent(ont.id)}`} variant="outlined" startIcon={<OpenInNewIcon />} sx={BUTTON_SX}>
                  Open ontology
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        {ont ? (
          <>
            {ontology && showBuild && (
              <Box role="group" aria-label={deleting ? 'Ontology deletion' : 'Ontology build'}>
                <JobStatusCompact {...ontologyJobStatus(ontology)} fullWidth />
              </Box>
            )}
            {!deleting && build && showBuild && !isBuildRunning(build) && <Line>Open the ontology to see why and try again.</Line>}
            <Line>
              {ontology ? `${fmt(ontology.nodeCount)} nodes · ${fmt(ontology.relationshipCount)} relationships` : 'Counts not available'}
              {vi ? ` · value index ${fmt(vi.fieldsIndexed)} fields` : ''}
            </Line>
            <Line>Built {toValidDate(ont.builtAt) ? <RelativeTime value={ont.builtAt} /> : 'at an unknown time'}.</Line>
            {ont.outOfDate && !props.rebuilding && !deleting && (
              <Alert severity="warning" sx={{ py: 0, overflowWrap: 'anywhere' }}>
                {outOfDateText(ont.outOfDate)}
              </Alert>
            )}
            {deleting ? (
              <Line>No longer available in the Data Agent.</Line>
            ) : (
              <FormControlLabel
                control={
                  <Switch
                    checked={ont.dataAgentEnabled}
                    onChange={(e) => props.onAvailabilityChange(e.target.checked)}
                    disabled={!props.canWriteOntology || props.togglingAvailability}
                  />
                }
                label={
                  <Typography variant="body2">
                    Available in the Data Agent
                    <Typography component="span" variant="body2" color="text.secondary">
                      {ont.dataAgentEnabled ? ' · shown to users' : ' · hidden from users'}
                    </Typography>
                  </Typography>
                }
                sx={{ mr: 0 }}
              />
            )}
          </>
        ) : (
          <Line>The ontology is built at install.</Line>
        )}
      </LayerCard>

      <LayerCard
        title="Questions"
        chip={<StatusChip status="ready" label={`${suite.layers.questions.count} in ${categoryCount} categories`} />}
        actions={
          <Button variant="outlined" startIcon={<ListAltOutlinedIcon />} onClick={props.onViewQuestions} sx={BUTTON_SX}>
            View questions
          </Button>
        }
      >
        <Line>Fixed for suite version {suite.version}, so results stay comparable.</Line>
        <Line>{fmt(counts.verifiedQueries)} verified examples ship with the suite.</Line>
      </LayerCard>
    </Box>
  );
}
