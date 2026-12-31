import { useMemo } from 'react';
import { Box, Table, TableContainer, Typography } from '@mui/material';
import type { DataAgentStreamEvent, NumberFormat, ResultCell } from '../../types';
import { alignsRight, cellText, columnFormat, previewType } from './answerCard';
import { getDataTableComponents } from './DataTable';
import { livePartsOf } from './answerSources';

interface StepResultPreviewProps {
  events: DataAgentStreamEvent[];
}

interface EarlyResult {
  stepId: number;
  columns: string[];
  rows: Array<Array<string | number | boolean | null>>;
  rowCount: number;
  truncated: boolean;
  /** Number formats by column position, as the event carried them (NF.1). */
  formats?: Array<NumberFormat | null>;
}

/** The latest `step_result` per step, in step order. What a step read for another one is no result (#649). */
export function extractEarlyResults(events: DataAgentStreamEvent[]): EarlyResult[] {
  const byStep = new Map<number, EarlyResult>();
  const parts = livePartsOf(events);
  for (const event of events) {
    if (event.type !== 'step_result' || typeof event.stepId !== 'number' || parts.has(event.stepId)) continue;
    const rows = event.rows ?? [];
    byStep.set(event.stepId, {
      stepId: event.stepId,
      columns: event.columns ?? [],
      rows,
      rowCount: event.rowCount ?? rows.length,
      truncated: event.truncated ?? false,
      formats: event.formats,
    });
  }
  return [...byStep.values()].sort((a, b) => a.stepId - b.stepId);
}

/** How one column is written: as the final table writes it (`cellText`). */
function columnStyle(result: EarlyResult, index: number) {
  const values: ResultCell[] = result.rows.map((row) => row[index] ?? null);
  const given = result.formats?.[index] ?? undefined;
  const column = { name: result.columns[index] ?? '', type: given ? ('number' as const) : previewType(values), format: given };
  const format = columnFormat(column, values);
  return { column, format, align: alignsRight(column, format) ? ('right' as const) : ('left' as const) };
}

function formatCell(value: ResultCell, { column, format }: ReturnType<typeof columnStyle>): string {
  return value === null ? 'NULL' : cellText(value, column, format);
}

/**
 * The result tables of SQL steps, shown while the answer is still being
 * written (DA2.10). The final message replaces them on `message_complete`.
 */
export function StepResultPreview({ events }: StepResultPreviewProps) {
  const results = useMemo(() => extractEarlyResults(events), [events]);
  if (results.length === 0) return null;

  // Same cells as markdown tables; own container, so the caption is the only row count
  const { thead: THead, tbody: TBody, tr: Tr, th: Th, td: Td } = getDataTableComponents();

  return (
    <Box component="section" aria-label="Query results so far" data-testid="step-result-preview" sx={{ mt: 1, mb: 2 }}>
      {results.map((result) => {
        const styles = result.columns.map((_, i) => columnStyle(result, i));
        return (
          <Box key={result.stepId}>
            <Typography variant="caption" color="text.secondary" component="p">
              {results.length > 1 ? `Step ${result.stepId} · ` : ''}
              {result.rowCount === 1 ? '1 row' : `${result.rowCount} rows`}
              {result.truncated ? ` (showing first ${result.rows.length})` : ''}
            </Typography>
            <Box sx={{ mt: 0.5, mb: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
              {/* Focusable, so a keyboard can scroll a wide table (#357) */}
              <TableContainer
                tabIndex={0}
                role="group"
                aria-label={`Step ${result.stepId} result`}
                sx={{ maxHeight: 400, overflow: 'auto', '&:focus-visible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 } }}
              >
                <Table stickyHeader size="small">
                  <THead>
                    <Tr>
                      {result.columns.map((column, i) => (
                        <Th key={`${column}-${i}`} align={styles[i].align}>
                          {column}
                        </Th>
                      ))}
                    </Tr>
                  </THead>
                  <TBody>
                    {result.rows.map((row, r) => (
                      <Tr key={r}>
                        {row.map((cell, c) => (
                          <Td key={c} align={styles[c]?.align}>
                            {styles[c] ? formatCell(cell, styles[c]) : String(cell ?? 'NULL')}
                          </Td>
                        ))}
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              </TableContainer>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}
