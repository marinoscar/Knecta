/**
 * A list of located problems (SMQ.15): where each one is (JSON pointer, line
 * when the text is known), which check found it (Ossie schema, Knecta, parse)
 * and, when the element exists on the model page, a link that jumps to it.
 */
import { Box, Chip, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { LocatedProblem } from '../../../services/semanticModelInterchange';
import { kindWord } from '../../shell/flowText';

const SOURCE_LABEL: Record<LocatedProblem['source'], string> = {
  ossie: 'Ossie schema',
  knecta: 'Knecta',
  parse: 'Parse',
};

export interface ProblemListProps {
  problems: LocatedProblem[];
  /** The address of a problem's element on the model page, or null when it has none there. */
  linkFor?: (problem: LocatedProblem) => string | null;
  /** The line of a problem in the text that was checked, when there is one. */
  lineFor?: (problem: LocatedProblem) => number | null;
  /** Called when a link is followed (a dialog closes itself). */
  onNavigate?: () => void;
  /** At most this many are listed; the rest are counted. */
  max?: number;
  'aria-label'?: string;
}

export function ProblemList({ problems, linkFor, lineFor, onNavigate, max = 50, 'aria-label': ariaLabel }: ProblemListProps) {
  const shown = problems.slice(0, max);
  return (
    <>
      <Box component="ul" aria-label={ariaLabel} sx={{ m: 0, pl: 2, maxHeight: 260, overflowY: 'auto' }}>
        {shown.map((p, i) => {
          const href = linkFor?.(p) ?? null;
          const line = p.line ?? lineFor?.(p) ?? null;
          return (
            <Typography key={`${p.pointer}:${p.code ?? ''}:${i}`} component="li" variant="body2" sx={{ overflowWrap: 'anywhere', mb: 0.75 }}>
              <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, mr: 0.75, verticalAlign: 'middle' }}>
                <Chip size="small" variant="outlined" label={SOURCE_LABEL[p.source]} sx={{ height: 20 }} />
                <Box component="code" sx={{ fontFamily: 'monospace', fontSize: '0.8125rem' }}>
                  {p.pointer || '/'}
                </Box>
                {line !== null && (
                  <Typography component="span" variant="caption" color="text.secondary">
                    {`line ${line}${p.column ? `, column ${p.column}` : ''}`}
                  </Typography>
                )}
                {p.document === 'result' && (
                  <Typography component="span" variant="caption" color="text.secondary">
                    in the merged result
                  </Typography>
                )}
              </Box>
              {p.message}
              {p.element && (
                <>
                  {' '}
                  {href ? (
                    <Link
                      component={RouterLink}
                      to={href}
                      onClick={onNavigate}
                      sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, px: 0.5, verticalAlign: 'middle' }}
                    >
                      {`Go to ${kindWord(p.element.kind)} ${p.element.key}`}
                    </Link>
                  ) : (
                    <Typography component="span" variant="body2" color="text.secondary">
                      {`(${kindWord(p.element.kind)} ${p.element.key})`}
                    </Typography>
                  )}
                </>
              )}
            </Typography>
          );
        })}
      </Box>
      {problems.length > shown.length && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {`and ${(problems.length - shown.length).toLocaleString('en-US')} more`}
        </Typography>
      )}
    </>
  );
}
