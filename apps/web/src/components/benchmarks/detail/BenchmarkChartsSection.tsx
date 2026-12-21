// The two charts of a benchmark (issue #253, docs/specs/BENCHMARKS.md §11):
// accuracy by category, and accuracy against cost per correct answer. Each
// chart is lazy-loaded, has `role="img"`, and is described by a table of the
// same numbers (`aria-describedby`). A legend is always present. While the
// headline is withheld, neither chart shows an accuracy figure.
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Accordion, AccordionDetails, AccordionSummary, Box, Paper, Skeleton, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material';
import { lazy, Suspense, useId, type ReactNode } from 'react';

import type { BenchmarkScorecard } from '../../../types/benchmark-scorecard';
import { formatUsdSmall } from '../format';
import { swatchSx, type ArmInfo } from './arms';
import { categoryRows, costPoints, isPlotted, pct0 } from './chartData';

const CategoryAccuracyChart = lazy(() => import('./CategoryAccuracyChart'));
const AccuracyCostChart = lazy(() => import('./AccuracyCostChart'));

/** The arms, each with its colour and letter. */
export function ArmLegend({ arms }: { arms: readonly ArmInfo[] }) {
  return (
    <Stack component="ul" aria-label="Legend" direction="row" spacing={2} useFlexGap sx={{ listStyle: 'none', p: 0, m: 0, flexWrap: 'wrap' }}>
      {arms.map((a) => (
        <Stack key={a.ref} component="li" direction="row" spacing={0.75} sx={{ alignItems: 'center', minWidth: 0 }}>
          <Box component="span" aria-hidden sx={swatchSx(a.color)} />
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {a.letter} · {a.label}
            {a.control ? ' (control)' : ''}
          </Typography>
        </Stack>
      ))}
    </Stack>
  );
}

function ChartCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

/** A chart as an image described by its table. */
function ChartImage({ label, tableId, height, children }: { label: string; tableId: string; height: number; children: ReactNode }) {
  return (
    <Box role="img" aria-label={label} aria-describedby={tableId} sx={{ width: '100%', minWidth: 0, minHeight: height }}>
      <Suspense fallback={<Skeleton variant="rectangular" height={height} sx={{ borderRadius: 1 }} />}>{children}</Suspense>
    </Box>
  );
}

const headCell = { fontWeight: 600, whiteSpace: 'nowrap' } as const;
/** The cost table's headers may wrap ("Cost per / correct"), so the Arm column keeps its room. */
const wrapHeadCell = { fontWeight: 600, whiteSpace: 'normal', minWidth: 72 } as const;
/** A scroll region that takes focus shows it. */
const focusRing = { '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 } } as const;

export interface BenchmarkChartsSectionProps {
  scorecard: BenchmarkScorecard;
  arms: ArmInfo[];
}

export function BenchmarkChartsSection({ scorecard, arms }: BenchmarkChartsSectionProps) {
  const categoryTableId = useId();
  const costTableId = useId();
  const rows = categoryRows(scorecard, arms);
  const points = costPoints(scorecard, arms);
  const plotted = points.filter(isPlotted);
  const anyJudged = scorecard.arms.some((a) => a.accuracy.judged > 0);

  if (scorecard.health.headlineWithheld) {
    return (
      <ChartCard title="Accuracy">
        <Typography variant="body2" color="text.secondary">
          Headline withheld: accuracy by category and against cost are not shown while the run is unhealthy. {scorecard.health.reason ?? ''}
        </Typography>
      </ChartCard>
    );
  }
  if (!anyJudged || rows.length === 0) {
    return (
      <ChartCard title="Accuracy">
        <Typography variant="body2" color="text.secondary">
          Nothing judged yet. The charts appear once trials are judged.
        </Typography>
      </ChartCard>
    );
  }

  const categoryHeight = 48 + rows.length * Math.max(28, arms.length * 9 + 12);
  return (
    <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 3fr) minmax(0, 2fr)' }, alignItems: 'start' }}>
      <ChartCard title="Accuracy by category">
        <ArmLegend arms={arms} />
        <ChartImage label="Accuracy by category, percent of trials correct, one bar per arm" tableId={categoryTableId} height={categoryHeight}>
          <CategoryAccuracyChart rows={rows} arms={arms} />
        </ChartImage>
        <Accordion disableGutters variant="outlined" sx={{ mt: 1.5, '&::before': { display: 'none' } }}>
          <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: 44 }}>
            <Typography variant="body2">Accuracy by category as a table</Typography>
          </AccordionSummary>
          <AccordionDetails sx={{ p: 0 }}>
            <TableContainer tabIndex={0} role="region" aria-label="Accuracy by category, as a table" sx={{ maxWidth: '100%', ...focusRing }}>
              <Table size="small" id={categoryTableId} aria-label="Accuracy by category, percent of trials correct">
                <TableHead>
                  <TableRow>
                    <TableCell sx={headCell}>Category</TableCell>
                    <TableCell sx={headCell} align="right">
                      Questions
                    </TableCell>
                    {arms.map((a) => (
                      <TableCell key={a.ref} sx={headCell} align="right">
                        <abbr title={a.label}>{a.letter}</abbr>
                      </TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.category}>
                      <TableCell component="th" scope="row">
                        {r.category}
                      </TableCell>
                      <TableCell align="right">{r.questions}</TableCell>
                      {r.values.map((v, i) => (
                        <TableCell key={arms[i].ref} align="right">
                          {pct0(v)}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </AccordionDetails>
        </Accordion>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          Percent of judged trials correct, per category and arm.
        </Typography>
      </ChartCard>

      <ChartCard title="Accuracy against cost">
        <ArmLegend arms={arms} />
        {plotted.length > 0 ? (
          <ChartImage label="Accuracy against cost per correct answer, one point per arm with its 95% interval" tableId={costTableId} height={320}>
            <AccuracyCostChart points={plotted} />
          </ChartImage>
        ) : (
          <Typography variant="body2" color="text.secondary" sx={{ my: 2 }}>
            No arm has a correct answer yet, so there is no cost per correct answer to plot.
          </Typography>
        )}
        {/* Scrolls sideways only when the card is narrower than the table; it can then take focus and be scrolled with the keyboard. */}
        <TableContainer tabIndex={0} role="region" aria-label="Accuracy against cost, as a table" sx={{ maxWidth: '100%', mt: 1, ...focusRing }}>
          <Table size="small" id={costTableId} aria-label="Accuracy against cost per correct answer">
            <TableHead>
              <TableRow>
                <TableCell sx={headCell}>Arm</TableCell>
                <TableCell sx={headCell} align="right">
                  Accuracy
                </TableCell>
                <TableCell sx={wrapHeadCell} align="right">
                  95% interval
                </TableCell>
                <TableCell sx={wrapHeadCell} align="right">
                  Cost per correct
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {points.map((p) => (
                <TableRow key={p.arm.ref}>
                  {/* At least 10 characters wide, broken between words only: never letter by letter. */}
                  <TableCell component="th" scope="row" sx={{ minWidth: 112, overflowWrap: 'break-word', wordBreak: 'normal' }}>
                    {p.arm.letter} · {p.arm.label}
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    {p.accuracy === null ? '—' : `${p.accuracy.toFixed(1)}%`}
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    {p.low === null || p.high === null ? '—' : `${p.low.toFixed(1)} to ${p.high.toFixed(1)}`}
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    {formatUsdSmall(p.costPerCorrect, p.atLeast) ?? 'No correct answer'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          Whiskers are the 95% interval. Arms whose intervals overlap are tied; run more trials to separate them.
        </Typography>
      </ChartCard>
    </Box>
  );
}
