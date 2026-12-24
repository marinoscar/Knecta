/** What a finished run found between its connections (#646): how many pairs were compared, and why some are not in the model. */
import { Box, Typography } from '@mui/material';
import type { CrossSourceReport } from '../../../services/semanticModelRuns';
import { crossSourceReason } from '../review/crossSourceProof';
import { CodeText } from '../review/ReviewParts';
import { endText, foundSentence } from './runPhases';
import { n } from './runReport';

/** Pairs listed; the rest are counted. */
const LISTED = 10;

type Pair = CrossSourceReport['excluded'][number];

export function AcrossConnectionsReport({ found }: { found: CrossSourceReport }) {
  const { checks, excluded, rejected } = found;
  const facts: [string, number, boolean][] = [
    ['Pairs of keys compared', found.candidates, true],
    ['Proved', checks.passed, true],
    ['Not proven, in the model for your decision', checks.inconclusive, checks.inconclusive > 0],
    ['Not added', checks.failed, checks.failed > 0],
    ['Left out by the generation context', excluded.length, excluded.length > 0],
    ['Over the limit of a run, not compared', found.overLimit, found.overLimit > 0],
  ];
  const text = (r: Pair | CrossSourceReport['rejected'][number]) => `${endText(r.fromDataset, r.fromColumns)} → ${endText(r.toDataset, r.toColumns)}`;
  const left = [
    ...rejected.map((r) => ({ pair: text(r), why: foundSentence(r) })),
    ...excluded.map((r) => ({ pair: text(r), why: `Not compared: ${crossSourceReason(r.reasonCode, 'short') ?? r.reasonCode.replace(/_/g, ' ')}` })),
  ];
  return (
    <>
      {found.selectionFailed && (
        <Typography variant="body2" sx={{ mb: 1.5, color: 'warning.main' }}>
          The AI did not answer for this step, so links that only the generation context names were not looked for. Generate again, or add them by hand.
        </Typography>
      )}
      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', rowGap: 1, columnGap: 2 }}>
        {facts
          .filter(([, , shown]) => shown)
          .map(([label, value]) => (
            <Box key={label} sx={{ display: 'contents' }}>
              <Typography component="dt" variant="body2" color="text.secondary">
                {label}
              </Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {n(value)}
              </Typography>
            </Box>
          ))}
      </Box>
      {left.length > 0 && (
        <Box component="ul" aria-label="Pairs that are not in the model" sx={{ m: 0, mt: 2, p: 0, listStyle: 'none', borderTop: 1, borderColor: 'divider' }}>
          {left.slice(0, LISTED).map((l, i) => (
            <Box component="li" key={`${l.pair}:${i}`} sx={{ pt: 1.5 }}>
              <CodeText>{l.pair}</CodeText>
              <Typography variant="body2" color="text.secondary">
                {l.why}
              </Typography>
            </Box>
          ))}
          {left.length > LISTED && (
            <Typography component="li" variant="body2" color="text.secondary" sx={{ pt: 1.5 }}>
              {`${n(left.length - LISTED)} more are not listed.`}
            </Typography>
          )}
        </Box>
      )}
    </>
  );
}
