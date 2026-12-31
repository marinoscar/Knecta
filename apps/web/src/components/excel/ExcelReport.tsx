/**
 * The report of a checked workbook (#1266, mocks 06 to 08): the file, the four
 * totals, what will change, the rows to fix and the notice on an older file.
 */
import { useState, type ReactNode } from 'react';
import { Alert, AlertTitle, Box, Button, Checkbox, FormControlLabel, Typography } from '@mui/material';
import TableChartIcon from '@mui/icons-material/TableChartOutlined';
import DocumentIcon from '@mui/icons-material/DescriptionOutlined';
import type { ExcelOutdated, ExcelRowChange, ExcelRowProblem } from '../../services/excelWorkbooks';
import { formatDayMonth, useDisplayTimeZone } from '../../ui';
import { CHANGE_WORDS, changeDetail, elementName, n, plural, problemText, type ExcelTotals } from './excelText';

/** How many changes show before "Show n more changes". */
export const FIRST_CHANGES = 5;

export function ReportFile({ name, line, action, document = false }: { name: string; line: ReactNode; action?: ReactNode; document?: boolean }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5, border: 1, borderColor: 'divider', borderRadius: 2, p: 1.5 }}>
      {document ? <DocumentIcon color="primary" aria-hidden /> : <TableChartIcon color="success" aria-hidden />}
      <Box sx={{ flex: 1, minWidth: 160 }}>
        <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{name}</Typography>
        <Typography variant="body2" color="text.secondary">
          {line}
        </Typography>
      </Box>
      {action}
    </Box>
  );
}

const TILE_COLOR = { added: 'success.main', changed: 'primary.main', renamed: 'info.main', removed: 'error.main' } as const;

export function ReportTotals({ totals }: { totals: ExcelTotals }) {
  return (
    <Box component="ul" aria-label="Totals" sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 1, listStyle: 'none', m: 0, p: 0 }}>
      {(['added', 'changed', 'renamed', 'removed'] as const).map((key) => (
        <Box component="li" key={key} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: { xs: 1, sm: 1.5 } }}>
          <Typography
            component="span"
            sx={{ display: 'block', fontSize: { xs: 22, sm: 28 }, fontWeight: 700, color: totals[key] === 0 && key === 'removed' ? 'text.secondary' : TILE_COLOR[key] }}
          >
            {n(totals[key])}
          </Typography>
          <Typography component="span" variant="body2" color="text.secondary">
            {CHANGE_WORDS[key]}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

export const CHANGE_COLOR: Record<ExcelRowChange['change'], string> = { added: 'success.main', changed: 'primary.main', renamed: 'info.main', removed: 'error.main' };

/** Removals first, then what was also changed in Knecta, then the rest as the file has it. */
export function orderChanges(changes: readonly ExcelRowChange[]): ExcelRowChange[] {
  const rank = (c: ExcelRowChange) => (c.change === 'removed' ? 0 : c.changedSince ? 1 : 2);
  return [...changes].sort((a, b) => rank(a) - rank(b));
}

function ChangeRow({ change }: { change: ExcelRowChange }) {
  const where = [change.sheet, change.row === null ? null : `row ${change.row}`].filter(Boolean).join(', ');
  return (
    <Box component="li" sx={{ display: 'grid', gridTemplateColumns: { xs: '76px minmax(0, 1fr)', sm: '90px minmax(0, 1fr) auto' }, columnGap: 1.5, py: 1.25, borderTop: 1, borderColor: 'divider' }}>
      <Typography variant="body2" sx={{ fontWeight: 600, color: CHANGE_COLOR[change.change] }}>
        {CHANGE_WORDS[change.change]}
      </Typography>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
          {change.title ?? elementName(change.kind, change.key)}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {changeDetail(change)}
          {change.changedSince && (
            <Box component="span" sx={{ color: 'warning.main' }}>
              {' · also changed in Knecta since the export'}
            </Box>
          )}
        </Typography>
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ gridColumn: { xs: 2, sm: 'auto' } }}>
        {where}
      </Typography>
    </Box>
  );
}

export function ReportChanges({ changes, total }: { changes: readonly ExcelRowChange[]; total: number }) {
  const [all, setAll] = useState(false);
  const ordered = orderChanges(changes);
  const shown = all ? ordered : ordered.slice(0, FIRST_CHANGES);
  const more = ordered.length - shown.length;
  return (
    <Box component="section" aria-label="What will change">
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
        What will change
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {shown.map((c) => (
          <ChangeRow key={`${c.sheet} ${c.row} ${c.kind} ${c.key} ${c.change}`} change={c} />
        ))}
      </Box>
      {more > 0 && (
        <Button onClick={() => setAll(true)} sx={{ minHeight: 44 }}>
          {`Show ${plural(more, 'more change', 'more changes')}`}
        </Button>
      )}
      {total > changes.length && (
        <Typography variant="body2" color="text.secondary">{`Only the first ${n(changes.length)} of ${n(total)} changes are listed. All of them are saved.`}</Typography>
      )}
    </Box>
  );
}

/** "4 rows need fixing". */
export function problemsTitle(problems: readonly ExcelRowProblem[], total: number): string {
  const rows = new Set(problems.filter((p) => p.row !== null).map((p) => `${p.sheet} ${p.row}`)).size;
  const complete = total <= problems.length;
  if (complete && rows > 0 && problems.every((p) => p.row !== null)) return `${plural(rows, 'row needs', 'rows need')} fixing`;
  return `${plural(Math.max(total, problems.length), 'problem needs', 'problems need')} fixing`;
}

export function ProblemList({ problems, total, label, fileLabel = 'The workbook' }: { problems: readonly ExcelRowProblem[]; total: number; label: string; /** Heads the problems of no sheet. */ fileLabel?: string }) {
  const sheets = new Map<string, ExcelRowProblem[]>();
  for (const p of problems) sheets.set(p.sheet ?? fileLabel, [...(sheets.get(p.sheet ?? fileLabel) ?? []), p]);
  return (
    <Box component="section" aria-label={label}>
      {[...sheets].map(([sheet, rows]) => (
        <Box key={sheet} sx={{ mb: 1.5 }}>
          <Typography component="h3" variant="subtitle2">
            {sheet}
          </Typography>
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {rows.map((p, i) => (
              <Box component="li" key={`${p.row} ${p.column} ${p.code} ${i}`} sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: p.row === null && p.column === null ? 'minmax(0, 1fr)' : '80px 140px minmax(0, 1fr)' }, columnGap: 1.5, py: 1, borderTop: 1, borderColor: 'divider' }}>
                {(p.row !== null || p.column !== null) && (
                  <>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {p.row === null ? '' : `Row ${p.row}`}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {p.column ?? ''}
                    </Typography>
                  </>
                )}
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  {problemText(p)}
                </Typography>
              </Box>
            ))}
          </Box>
        </Box>
      ))}
      {total > problems.length && <Typography variant="body2" color="text.secondary">{`Only the first ${n(problems.length)} of ${n(total)} are listed.`}</Typography>}
    </Box>
  );
}

export interface OutdatedNoticeProps {
  outdated: ExcelOutdated;
  noun: string;
  accepted: boolean;
  onAccept: (accepted: boolean) => void;
}

/** "María López on Dec 14, Javier Castillo on Dec 15 and 3 others". */
export function changedByText({ changedBy, changedByTotal }: ExcelOutdated, timeZone: string): string {
  const people = changedBy.slice(0, 5).map((p) => `${p.displayName ?? 'someone'} on ${formatDayMonth(p.at, undefined, { timeZone })}`);
  const others = Math.max(changedByTotal, changedBy.length) - people.length;
  return `${people.join(', ')}${others > 0 ? ` and ${plural(others, 'other')}` : ''}`;
}

export function OutdatedNotice({ outdated, noun, accepted, onAccept }: OutdatedNoticeProps) {
  const timeZone = useDisplayTimeZone();
  const who = outdated.changedBy.length > 0 ? changedByText(outdated, timeZone) : null;
  return (
    <Alert severity="warning" variant="outlined">
      <AlertTitle>{`The ${noun} changed after this file was exported`}</AlertTitle>
      <Typography variant="body2">
        {`The file is from version ${outdated.fileVersion}. The ${noun} is now version ${outdated.currentVersion}. Importing can undo what others changed since${who ? `: ${who}.` : '.'}`}
      </Typography>
      {!outdated.marked && <Typography variant="body2">Knecta cannot tell which elements changed since.</Typography>}
      <FormControlLabel control={<Checkbox checked={accepted} onChange={(e) => onAccept(e.target.checked)} />} label="I looked at the changes below" sx={{ minHeight: 44 }} />
    </Alert>
  );
}
