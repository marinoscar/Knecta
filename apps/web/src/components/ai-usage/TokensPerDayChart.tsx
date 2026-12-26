// Tokens per day, stacked by token type, with a legend and the same figures as
// a table. Used by the administrator's pages and by a person's own.
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Accordion, AccordionDetails, AccordionSummary, Box, Skeleton, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material';
import { lazy, Suspense, useId } from 'react';

import type { UsageDay } from '../../types/aiUsage';
import { formatCalendarDay } from '../../ui';
import { TokenTypeSwatch } from './TokenTypeTiles';
import { TOKEN_TYPES, useTokenTypeColor } from './tokenTypes';

const TokensPerDayBars = lazy(() => import('./TokensPerDayBars'));

export interface TokensPerDayChartProps {
  /** Every day of the period, in order. */
  days: readonly UsageDay[];
  /** The daily cap, drawn as a dashed line; leave it out without one. */
  cap?: number | null;
}

export function TokensPerDayChart({ days, cap = null }: TokensPerDayChartProps) {
  const colorOf = useTokenTypeColor();
  const tableId = useId();
  return (
    <>
      <Stack component="ul" aria-label="Legend" direction="row" spacing={2} useFlexGap sx={{ listStyle: 'none', p: 0, m: 0, mb: 1, flexWrap: 'wrap', rowGap: 0.5 }}>
        {TOKEN_TYPES.map((type) => (
          <Stack key={type.key} component="li" direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
            <TokenTypeSwatch color={colorOf(type)} />
            <Typography variant="body2">{type.label}</Typography>
          </Stack>
        ))}
      </Stack>
      <Box role="img" aria-label={`Tokens per day by token type${cap === null ? '' : `, with the daily cap of ${cap.toLocaleString()} tokens`}`} aria-describedby={tableId} sx={{ minWidth: 0 }}>
        <Suspense fallback={<Skeleton variant="rounded" height={280} />}>
          <TokensPerDayBars days={days} cap={cap} />
        </Suspense>
      </Box>
      <Accordion variant="outlined" disableGutters sx={{ mt: 2, borderRadius: 1, '&::before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Typography variant="body2" component="h3">
            Tokens per day as a table
          </Typography>
        </AccordionSummary>
        <AccordionDetails sx={{ p: 0 }}>
          <TableContainer tabIndex={0} role="region" aria-label="Tokens per day" sx={{ maxHeight: 400 }}>
            <Table id={tableId} size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  <TableCell>Day (UTC)</TableCell>
                  {TOKEN_TYPES.map((type) => (
                    <TableCell key={type.key} align="right">
                      {type.label}
                    </TableCell>
                  ))}
                  <TableCell align="right">Total</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {days.map((day) => (
                  <TableRow key={day.date}>
                    <TableCell component="th" scope="row" sx={{ whiteSpace: 'nowrap' }}>
                      {formatCalendarDay(day.date)}
                    </TableCell>
                    {TOKEN_TYPES.map((type) => (
                      <TableCell key={type.key} align="right">
                        {day[type.key].toLocaleString()}
                      </TableCell>
                    ))}
                    <TableCell align="right" sx={{ fontWeight: 600 }}>
                      {day.totalTokens.toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </AccordionDetails>
      </Accordion>
    </>
  );
}
