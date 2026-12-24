import { Box, Chip, Typography } from '@mui/material';
import { Hub } from '@mui/icons-material';
import type { DiscoveryData, GroundedStepData, GroundedTreeData, JoinPlanData } from './insightsUtils';
import { formatDurationMs, formatRetrievalScore } from './insightsUtils';
import { JOINED_IN_KNECTA, isPart, partLabel } from './answerSources';
import { useConnectionName } from './ConnectionNames';

/** Retrieval hits shown in the section. */
const MAX_HITS = 10;

const STATUS_LABELS: Record<GroundedStepData['status'], string> = {
  ok: 'join tree',
  ambiguous: 'alternatives',
  single: 'one dataset',
  not_connected: 'not connected',
  no_datasets: 'no dataset',
  not_resolved: 'no SQL',
};

const STATUS_COLORS: Record<GroundedStepData['status'], 'success' | 'warning' | 'error' | 'default'> = {
  ok: 'success',
  ambiguous: 'warning',
  single: 'default',
  not_connected: 'error',
  no_datasets: 'error',
  not_resolved: 'default',
};

function TreeEdges({ tree, used }: { tree: GroundedTreeData; used?: string[] }) {
  if (tree.edges.length === 0) return null;
  return (
    <Box component="ol" sx={{ m: 0, pl: 2.5 }}>
      {tree.edges.map((e) => {
        const on = e.fromColumns
          .map((c, i) => `${e.fromDataset}.${c} = ${e.toDataset}.${e.toColumns[i] ?? '?'}`)
          .join(' AND ');
        const isUsed = used?.includes(e.relationshipName);
        return (
          <Typography
            key={`${e.relationshipName}-${e.fromDataset}-${e.toDataset}`}
            component="li"
            variant="caption"
            sx={{ fontFamily: 'monospace', fontWeight: isUsed ? 600 : 400 }}
          >
            {on} ({e.relationshipName})
          </Typography>
        );
      })}
    </Box>
  );
}

function StepGrounding({ step }: { step: GroundedStepData }) {
  const connectionName = useConnectionName();
  return (
    <Box sx={{ mb: 1.5 }} data-testid={`grounding-step-${step.stepId}`}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 0.5 }}>
        <Typography variant="body2" fontWeight={500}>
          {isPart(step) ? partLabel({ partOf: step.partOf!, datasets: [] }) : `Step ${step.stepId}`}
        </Typography>
        <Chip
          size="small"
          label={STATUS_LABELS[step.status] ?? step.status}
          color={STATUS_COLORS[step.status] ?? 'default'}
          sx={{ fontSize: '0.7rem', height: 20 }}
        />
        {(step.sourceKey || step.combine) && (
          <Chip size="small" variant="outlined" label={step.sourceKey ? connectionName(step.sourceKey) : JOINED_IN_KNECTA} sx={{ fontSize: '0.7rem', height: 20 }} />
        )}
      </Box>
      {step.datasets.length > 0 && (
        <Typography variant="caption" component="div">
          Datasets: {step.datasets.join(', ')}
        </Typography>
      )}
      {step.bridgeDatasets.length > 0 && (
        <Typography variant="caption" component="div">
          Bridge tables: {step.bridgeDatasets.join(', ')}
        </Typography>
      )}
      {step.tree && <TreeEdges tree={step.tree} used={step.relationshipsUsed} />}
      {!step.tree &&
        step.alternatives.map((alt, i) => (
          <Box key={i} sx={{ mt: 0.5 }}>
            <Typography variant="caption" color="text.secondary" component="div">
              Alternative {String.fromCharCode(65 + i)}
            </Typography>
            <TreeEdges tree={alt} used={step.relationshipsUsed} />
          </Box>
        ))}
      {step.disconnected && step.disconnected.length > 0 && (
        <Typography variant="caption" color="error" component="div">
          No declared path: {step.disconnected.map(([a, b]) => `${a} and ${b}`).join('; ')}
        </Typography>
      )}
      {step.blocked && step.blocked.length > 0 && (
        <Typography variant="caption" color="error" component="div">
          Not confirmed between connections: {step.blocked.map((b) => `${b.relationshipName} (${b.fromDataset} and ${b.toDataset})`).join('; ')}
        </Typography>
      )}
      {step.warnings.map((w, i) => (
        <Typography key={i} variant="caption" color="text.secondary" component="div">
          {w}
        </Typography>
      ))}
    </Box>
  );
}

interface GroundingSectionProps {
  joinPlan: JoinPlanData | null;
  discovery: DiscoveryData | null;
}

/**
 * Grounding (DA2.7): retrieval hits, each step's join tree or alternatives,
 * and timings. Shown for join plans of version 2 only; messages answered by
 * the Navigator keep the Join Graph section alone.
 */
export function GroundingSection({ joinPlan, discovery }: GroundingSectionProps) {
  if (!joinPlan || joinPlan.version !== 2) return null;
  const steps = (joinPlan.steps ?? []).filter((s) => s.status !== 'not_resolved');
  const hits = (discovery?.retrieval ?? []).slice(0, MAX_HITS);
  const timings = discovery?.timings;

  return (
    <Box sx={{ p: 2 }} data-testid="grounding-section">
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
        <Hub sx={{ fontSize: 18, color: 'text.secondary' }} />
        <Typography variant="subtitle2" component="h4" fontWeight={600}>
          Grounding
        </Typography>
      </Box>

      {hits.length > 0 && (
        <Box sx={{ mb: 1 }}>
          <Typography variant="caption" color="text.secondary">
            Retrieval hits
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
            {hits.map((h) => (
              <Chip
                key={`${h.type}-${h.node}`}
                size="small"
                variant="outlined"
                label={`${h.node} (${h.type}, ${formatRetrievalScore(h.score)})`}
                sx={{ fontSize: '0.75rem' }}
              />
            ))}
          </Box>
        </Box>
      )}

      {steps.map((s) => (
        <StepGrounding key={s.stepId} step={s} />
      ))}

      {(joinPlan.warnings ?? []).map((w, i) => (
        <Typography key={i} variant="caption" color="warning.main" component="div">
          {w}
        </Typography>
      ))}

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, mt: 0.5 }}>
        {timings && (
          <>
            <Typography variant="caption">Embedding: {formatDurationMs(timings.embeddingMs)}</Typography>
            <Typography variant="caption">Retrieval: {formatDurationMs(timings.retrievalMs)}</Typography>
          </>
        )}
        {joinPlan.timings && (
          <>
            <Typography variant="caption">Join resolution: {formatDurationMs(joinPlan.timings.resolveMs)}</Typography>
            <Typography variant="caption">Grounding: {formatDurationMs(joinPlan.timings.totalMs)}</Typography>
          </>
        )}
      </Box>
    </Box>
  );
}
