/** The rows of the three blocks of a run report (#1350): what the agent read, what it built and checked, and what of the query history, views and SQL files it could not use. */
import { Box, Typography } from '@mui/material';
import type { SemanticModelRunReport } from '../../../services/semanticModelRuns';
import type { EvidenceRow } from './EvidenceReport';
import { n, plural, relationshipChecks } from './runReport';

/** Sources listed; the rest are counted. */
const LISTED = 10;

export function ReportRows({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', rowGap: 1, columnGap: 2 }}>
      {rows.map(([k, v]) => (
        <Box key={k} sx={{ display: 'contents' }}>
          <Typography component="dt" variant="body2" color="text.secondary">
            {k}
          </Typography>
          <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
            {v}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

/** A count of nothing is left out. */
const some = (count: number | undefined, words: string) => (count ? [`${n(count)} ${words}`] : []);

/** Datasets, relationships and metrics with the outcome of their checks. */
export function builtRows(report: SemanticModelRunReport): [string, string][] {
  const { datasets, relationships, metrics } = report;
  const proofs = relationshipChecks(report);
  const relationshipParts = proofs
    ? [`${n(proofs.passed)} proven`, ...some(proofs.inconclusive, 'not proven'), ...some(proofs.notChecked, 'not checked')]
    : [`${n(relationships.kept)} kept`];
  // An older report does not say how many ran
  const metricParts =
    metrics.ran === undefined || !metrics.checks
      ? [`${n(metrics.kept)} kept`, ...some(metrics.rejected, 'rejected')]
      : [`${n(metrics.ran)} run on the warehouse`, ...some(metrics.checks.failed, 'failed'), ...some(metrics.checks.inconclusive, 'not certain'), ...some(metrics.checks.notChecked, 'not checked')];
  return [
    ['Datasets', [`${n(datasets.generated)} described`, ...some(datasets.failed.length, 'failed')].join(' · ')],
    ['Relationships', [...relationshipParts, ...some(relationships.rejected, 'rejected')].join(' · ')],
    ['Metrics', metrics.answer === 'failed' ? 'No usable answer from the model' : metricParts.join(' · ')],
  ];
}

export function EvidenceNotUsed({ rows }: { rows: readonly EvidenceRow[] }) {
  return (
    <Box component="ul" aria-label={rows.some((r) => r.id.startsWith('query_history:')) ? 'Query history, views and SQL files that were not used' : 'Views and SQL files that were not used'} sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {rows.slice(0, LISTED).map((row) => (
        <Box component="li" key={row.id} sx={{ overflowWrap: 'anywhere' }}>
          <Typography variant="body2" sx={{ fontWeight: 500 }}>
            {row.label}
          </Typography>
          {row.notes.map((note) => (
            <Typography key={note.text} variant="body2" sx={{ mt: 0.25, color: note.warning ? 'warning.main' : 'text.secondary' }}>
              {note.text}
            </Typography>
          ))}
        </Box>
      ))}
      {rows.length > LISTED && (
        <Typography component="li" variant="body2" color="text.secondary">
          {`${plural(rows.length - LISTED, 'more source is', 'more sources are')} not listed.`}
        </Typography>
      )}
    </Box>
  );
}
