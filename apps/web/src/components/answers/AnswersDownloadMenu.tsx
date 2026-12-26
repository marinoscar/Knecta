// The Download button of the Answers list (ANS.5, #976): a spreadsheet of the
// filtered answers, or their diagnostics with the same choice of contents as
// every other diagnostics download.
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CheckIcon from '@mui/icons-material/Check';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import { Alert, Button, Divider, ListItemIcon, ListItemText, ListSubheader, Menu, MenuItem, Typography } from '@mui/material';
import { useState } from 'react';

import { ANSWERS_EXPORT_MAX, exportOntologyAnswers } from '../../services/answers';
import { DIAGNOSTICS_EXPORT_MAX, exportOntologyDiagnostics } from '../../services/diagnostics';
import type { AnswersExportFormat, AnswersFilters } from '../../types/answers';
import type { DiagnosticsFile, DiagnosticsLevel } from '../../types/diagnostics';
import { FULL_LEVEL_WARNING, LEVELS } from '../diagnostics/DiagnosticsDownloadMenu';
import { TOUCH_BUTTON } from './FilterButton';
import { truncationText } from './format';
import { formatDate, useDisplayTimeZone } from '../../ui';

export interface AnswersDownloadMenuProps {
  ontologyId: string;
  /** The filters of the list, its period included. */
  filters: AnswersFilters;
  /** How many answers the filters match; null while it is not known. */
  total: number | null;
  /** Where the history cuts the period, null when it does not; undefined while it is not known. */
  historyFrom?: string | null;
  disabled: boolean;
  /** Fetch and save, and report it (`useDiagnosticsDownload`). */
  run: (fetchFile: () => Promise<DiagnosticsFile>, noun?: string) => Promise<DiagnosticsFile | null>;
  /** What to say about a file that was cut; null clears it. */
  onNote: (note: string | null) => void;
  /** Insights: "Download data", with the spreadsheets of the period's answers only. */
  dataOnly?: boolean;
}

/** "The 34 answers shown", or "The newest 500 of 812 answers". */
function holds(total: number | null, max: number, which = 'listed'): string {
  if (total === null) return `At most ${max.toLocaleString()} answers`;
  if (total > max) return `The newest ${max.toLocaleString()} of ${total.toLocaleString()} answers`;
  return total === 1 ? `The 1 answer ${which}` : `The ${total.toLocaleString()} answers ${which}`;
}

const SUBHEADER = { lineHeight: '32px', bgcolor: 'transparent' } as const;

export function AnswersDownloadMenu({ ontologyId, filters, total, historyFrom, disabled, run, onNote, dataOnly = false }: AnswersDownloadMenuProps) {
  const timeZone = useDisplayTimeZone();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [level, setLevel] = useState<DiagnosticsLevel>('shareable');
  // The diagnostics export has no Verified, "Can be saved" or Model filter: it holds more than the list then.
  const wider = Boolean(filters.verified || filters.savable || filters.model);

  // The spreadsheets apply the history on the server; the diagnostics routes have none,
  // so its start is sent as theirs. Older answers marked "keep" fall out of these files.
  const historyDay = historyFrom ? formatDate(historyFrom, { timeZone }) : null;

  const download = async (fetchFile: () => Promise<DiagnosticsFile>, noun: string, max: number) => {
    setAnchor(null);
    onNote(null);
    const file = await run(fetchFile, noun);
    if (file) onNote(truncationText(file, max));
  };
  const sheet = (format: AnswersExportFormat) => download(() => exportOntologyAnswers(ontologyId, filters, format), 'Answers', ANSWERS_EXPORT_MAX);
  const diagnostics = (format: 'jsonl' | 'md') => {
    const { to, timeZone: periodZone, outcome, mode, rating, signal, userId } = filters;
    const from = historyFrom ?? filters.from;
    return download(() => exportOntologyDiagnostics(ontologyId, { from, to, timeZone: periodZone, outcome, mode, rating, signal, userId }, format, level), 'Diagnostics', DIAGNOSTICS_EXPORT_MAX);
  };

  const item = (label: string, hint: string, onClick: () => void) => (
    <MenuItem onClick={onClick} sx={{ minHeight: 44, whiteSpace: 'normal' }}>
      <ListItemText primary={label} secondary={hint} />
    </MenuItem>
  );

  // An array, not a fragment: the menu reads its items for the arrow keys.
  const diagnosticsItems = () => [
    <Divider key="line" />,
    <ListSubheader key="heading" component="div" sx={SUBHEADER}>
      Diagnostics
    </ListSubheader>,
    <Typography key="about" variant="body2" color="text.secondary" component="li" role="presentation" sx={{ px: 2, pb: 0.5 }}>
      {historyDay
        ? `The answers since ${historyDay}, when the history starts, at most ${DIAGNOSTICS_EXPORT_MAX.toLocaleString()}, with the technical record of each. Older answers marked “keep” are not in these files.`
        : `${holds(wider ? null : total, DIAGNOSTICS_EXPORT_MAX)}, with the technical record of each.`}
      {wider && (filters.savable ? ' The Verified, Can be saved and Model filters do not apply.' : ' The Verified and Model filters do not apply.')}
      {historyFrom === undefined && ' You can download them once the list has loaded.'}
    </Typography>,
    ...LEVELS.map((choice) => (
      <MenuItem key={choice.level} role="menuitemradio" aria-checked={level === choice.level} onClick={() => setLevel(choice.level)} sx={{ minHeight: 44 }}>
        <ListItemIcon>{level === choice.level && <CheckIcon fontSize="small" />}</ListItemIcon>
        <ListItemText primary={choice.label} secondary={choice.hint} />
      </MenuItem>
    )),
    level === 'full' && (
      <Alert key="warning" severity="warning" sx={{ mx: 1, my: 0.5, whiteSpace: 'normal' }}>
        {FULL_LEVEL_WARNING}
      </Alert>
    ),
    <Divider key="line-2" />,
    <MenuItem key="jsonl" disabled={historyFrom === undefined} onClick={() => void diagnostics('jsonl')} sx={{ minHeight: 44 }}>
      Diagnostics (JSONL)
    </MenuItem>,
    <MenuItem key="md" disabled={historyFrom === undefined} onClick={() => void diagnostics('md')} sx={{ minHeight: 44 }}>
      Diagnostics (Markdown)
    </MenuItem>,
  ];

  return (
    <>
      <Button
        variant="outlined"
        startIcon={<FileDownloadOutlinedIcon />}
        endIcon={<ArrowDropDownIcon />}
        aria-haspopup="menu"
        aria-controls={anchor ? 'answers-download-menu' : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        disabled={disabled}
        onClick={(e) => {
          // Every opening starts at the safe level: "Full" is chosen on purpose each time.
          setLevel('shareable');
          setAnchor(e.currentTarget);
        }}
        sx={{ ...TOUCH_BUTTON, flexShrink: 0 }}
      >
        {dataOnly ? 'Download data' : 'Download'}
      </Button>
      <Menu
        id="answers-download-menu"
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { sx: { width: 340, maxWidth: 'calc(100vw - 32px)' } } }}
      >
        <ListSubheader component="div" sx={SUBHEADER}>
          Answers
        </ListSubheader>
        {item('Excel (.xlsx)', `${holds(total, ANSWERS_EXPORT_MAX, dataOnly ? 'of the period' : undefined)}, one row each`, () => void sheet('xlsx'))}
        {item('CSV', 'The same columns, for other tools', () => void sheet('csv'))}
        {!dataOnly && diagnosticsItems()}
      </Menu>
    </>
  );
}
