// Every question for every arm (issue #253, docs/specs/BENCHMARKS.md §11.3): per
// category, one row per arm and one cell per question. A cell is all pass
// (filled), mixed (half filled), none (an empty outline) or not judged
// (dashed): fill and shape differ, not only hue. Each cell has a tooltip and
// opens the question's trials on that arm.
import { Box, ButtonBase, Paper, Stack, Tooltip, Typography, type Theme } from '@mui/material';

import type { BenchmarkMatrixCell, BenchmarkMatrixRow, BenchmarkMatrixState, BenchmarkScorecard } from '../../../types/benchmark-scorecard';
import type { ArmInfo } from './arms';

const CELL = 20;

export const MATRIX_STATE_LABEL: Record<BenchmarkMatrixState, string> = {
  all: 'All trials pass',
  mixed: 'Mixed',
  none: 'None pass',
  not_judged: 'Not judged',
};

function cellSx(state: BenchmarkMatrixState) {
  return (theme: Theme) => {
    const base = { width: CELL, height: CELL, borderRadius: '4px', boxSizing: 'border-box' as const, borderWidth: 2, borderStyle: 'solid' };
    switch (state) {
      case 'all':
        return { ...base, bgcolor: theme.palette.success.main, borderColor: theme.palette.success.main };
      case 'mixed':
        return {
          ...base,
          borderColor: theme.palette.warning.main,
          background: `linear-gradient(135deg, ${theme.palette.warning.main} 50%, transparent 50%)`,
        };
      case 'none':
        return { ...base, bgcolor: 'transparent', borderColor: theme.palette.error.main };
      default:
        return { ...base, bgcolor: 'transparent', borderStyle: 'dashed', borderColor: theme.palette.text.disabled };
    }
  };
}

/** The state's swatch, for the legend. */
export function MatrixStateSwatch({ state }: { state: BenchmarkMatrixState }) {
  return <Box component="span" aria-hidden sx={[cellSx(state), { display: 'inline-block', flexShrink: 0 }]} />;
}

function cellText(row: BenchmarkMatrixRow, cell: BenchmarkMatrixCell, arm: ArmInfo | undefined, questionText?: string): string {
  const of = cell.judged === 0 ? 'nothing judged yet' : `${cell.passes} of ${cell.judged} judged trials passed`;
  return `${row.questionId}${questionText ? ` (${questionText})` : ''} · ${arm?.label ?? cell.armRef}: ${MATRIX_STATE_LABEL[cell.state]}, ${of}`;
}

export interface QuestionGridProps {
  scorecard: BenchmarkScorecard;
  arms: ArmInfo[];
  questionText: Record<string, string>;
  /** Opens the trials of a question on an arm. */
  onOpen: (questionId: string, armRef: string) => void;
}

export function QuestionGrid({ scorecard, arms, questionText, onOpen }: QuestionGridProps) {
  const states: BenchmarkMatrixState[] = ['all', 'mixed', 'none', 'not_judged'];
  return (
    <Paper variant="outlined" component="section" aria-labelledby="question-grid-title" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ justifyContent: 'space-between', mb: 2 }}>
        <Typography id="question-grid-title" variant="h6" component="h2">
          Every question, every arm
        </Typography>
        <Stack component="ul" aria-label="Cell states" direction="row" spacing={2} useFlexGap sx={{ listStyle: 'none', p: 0, m: 0, flexWrap: 'wrap', alignItems: 'center' }}>
          {states.map((s) => (
            <Stack key={s} component="li" direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
              <MatrixStateSwatch state={s} />
              <Typography variant="body2">{MATRIX_STATE_LABEL[s]}</Typography>
            </Stack>
          ))}
        </Stack>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Rows: {arms.map((a) => `${a.letter} ${a.label}`).join(' · ')}. Select a cell to list its trials.
      </Typography>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
        {scorecard.categories.map((category) => {
          const rows = scorecard.matrix.filter((r) => r.category === category);
          if (rows.length === 0) return null;
          return (
            <Box key={category} role="group" aria-label={category} sx={{ minWidth: 0, maxWidth: '100%' }}>
              <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>
                {category}
              </Typography>
              {arms.map((arm) => (
                <Stack key={arm.ref} direction="row" spacing={0.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.5 }}>
                  <Typography variant="caption" color="text.secondary" sx={{ width: 14, flexShrink: 0 }} aria-hidden>
                    {arm.letter}
                  </Typography>
                  {rows.map((row) => {
                    const cell = row.cells.find((c) => c.armRef === arm.ref);
                    if (!cell) return <Box key={row.questionId} sx={{ width: CELL, height: CELL }} />;
                    const text = cellText(row, cell, arm, questionText[row.questionId]);
                    return (
                      <Tooltip key={row.questionId} title={text}>
                        <ButtonBase
                          aria-label={text}
                          data-state={cell.state}
                          onClick={() => onOpen(row.questionId, arm.ref)}
                          sx={[cellSx(cell.state), { '&:focus-visible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: 2 } }]}
                        />
                      </Tooltip>
                    );
                  })}
                </Stack>
              ))}
            </Box>
          );
        })}
      </Box>
    </Paper>
  );
}
