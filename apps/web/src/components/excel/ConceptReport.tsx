/**
 * The preview of an ontology workbook (#1267, mock 11): the changes grouped by
 * concept, so that a renamed concept with new attributes reads as one thing,
 * and the concepts whose data columns were left alone.
 */
import { Alert, Box, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { ExcelRowChange, ExcelRowProblem } from '../../services/excelWorkbooks';
import { CHANGE_WORDS, conceptChangeText, n, plural } from './excelText';
import { CHANGE_COLOR } from './ExcelReport';

export interface ConceptGroup {
  concept: string;
  /** The change of the concept itself, if it has one. */
  head?: ExcelRowChange;
  rows: ExcelRowChange[];
}

/** In the order of the report: the API lists removals and rows changed in Knecta first. */
export function groupByConcept(changes: readonly ExcelRowChange[]): ConceptGroup[] {
  const groups = new Map<string, ConceptGroup>();
  for (const change of changes) {
    const concept = change.concept ?? change.title ?? change.key;
    let group = groups.get(concept);
    if (!group) groups.set(concept, (group = { concept, rows: [] }));
    if (change.kind === 'concept') {
      group.head = change;
      // A rename, an addition and a removal are said by the heading
      if (change.change === 'added' || change.change === 'removed' || !conceptChangeText(change).text) continue;
    }
    group.rows.push(change);
  }
  return [...groups.values()];
}

const SINCE = 'also changed in Knecta since the export';

function Badge({ head }: { head: ExcelRowChange }) {
  const was = head.previousTitle ?? head.previousKey;
  const [text, color] =
    head.change === 'renamed'
      ? [`Renamed, was “${was}”`, 'info.main']
      : head.change === 'added'
        ? ['New concept', 'success.main']
        : head.change === 'removed'
          ? ['Removed concept', 'error.main']
          : [null, undefined];
  return (
    <>
      {text && (
        <Typography component="span" variant="body2" sx={{ color, fontWeight: 600, overflowWrap: 'anywhere' }}>
          {text}
        </Typography>
      )}
      {head.changedSince && (
        <Typography component="span" variant="body2" sx={{ color: 'warning.main' }}>
          {SINCE}
        </Typography>
      )}
    </>
  );
}

function Row({ change }: { change: ExcelRowChange }) {
  // A renamed concept's other cells are changes, as its heading says the rename
  const word = change.kind === 'concept' ? 'changed' : change.change;
  const { text, verb } = conceptChangeText(change);
  const at = verb ? text.indexOf(` ${verb} `) : -1;
  const where = [change.sheet, change.row === null ? null : `row ${change.row}`].filter(Boolean).join(', ');
  return (
    <Box component="li" sx={{ display: 'grid', gridTemplateColumns: { xs: '76px minmax(0, 1fr)', sm: '90px minmax(0, 1fr) auto' }, columnGap: 1.5, px: 2, py: 1.25, borderTop: 1, borderColor: 'divider' }}>
      <Typography variant="body2" sx={{ fontWeight: 600, color: CHANGE_COLOR[word] }}>
        {CHANGE_WORDS[word]}
      </Typography>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {at < 0 ? (
          text
        ) : (
          <>
            {text.slice(0, at + 1)}
            <strong>{verb}</strong>
            {text.slice(at + 1 + verb!.length)}
          </>
        )}
        {change.kind !== 'concept' && change.changedSince && (
          <Box component="span" sx={{ color: 'warning.main' }}>{` · ${SINCE}`}</Box>
        )}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ gridColumn: { xs: 2, sm: 'auto' } }}>
        {where}
      </Typography>
    </Box>
  );
}

/** Every change the API listed (at most 500) is drawn: rows of text stay quick at that size. */
export function ConceptReport({ changes, total }: { changes: readonly ExcelRowChange[]; total: number }) {
  const groups = groupByConcept(changes);
  const cut = total > changes.length;
  return (
    <Box component="section" aria-label="What will change">
      <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1, mb: 1 }}>
        <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
          What will change
        </Typography>
        <Typography variant="subtitle1" color="text.secondary">
          {/* Of a cut list the number of concepts is not known */}
          {`· ${cut ? '' : `${plural(groups.length, 'concept')}, `}${plural(total, 'change')}`}
        </Typography>
      </Box>
      {cut && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{`Only the first ${n(changes.length)} of ${n(total)} changes are listed. All of them are saved.`}</Typography>
      )}
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {groups.map(({ concept, head, rows }) => (
          <Box key={concept} component="section" aria-label={concept} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden' }}>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5, px: 2, py: 1.25, bgcolor: 'action.hover' }}>
              <Typography component="h4" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                {concept}
              </Typography>
              {head && <Badge head={head} />}
            </Box>
            {rows.length > 0 && (
              <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {rows.map((c) => (
                  <Row key={`${c.sheet} ${c.row} ${c.kind} ${c.key} ${c.change}`} change={c} />
                ))}
              </Box>
            )}
          </Box>
        ))}
      </Box>
    </Box>
  );
}

export interface ConnectedConcept {
  name: string;
  /** Technical name, for the link. */
  key: string;
}

/**
 * The `ALREADY_CONNECTED` warnings as one concept each. A warning that does not
 * say its concept, nor shares a row with a change that does, stays a note.
 */
export function splitConnected(changes: readonly ExcelRowChange[], warnings: readonly ExcelRowProblem[], grouped: boolean) {
  const connected = new Map<string, ConnectedConcept>();
  const notes: ExcelRowProblem[] = [];
  for (const warning of warnings) {
    if (!grouped || warning.code !== 'ALREADY_CONNECTED') {
      notes.push(warning);
      continue;
    }
    const change = changes.find((c) => c.sheet === warning.sheet && c.row === warning.row && c.concept);
    const name = warning.concept ?? change?.concept;
    const key = warning.conceptKey ?? change?.key.split('/')[0];
    if (name && key) connected.set(key, { name, key });
    else notes.push(warning);
  }
  return { connected: [...connected.values()], notes };
}

export function ConnectedWarnings({ connected, hrefOf }: { connected: readonly ConnectedConcept[]; hrefOf: (technicalName: string) => string }) {
  return (
    <>
      {connected.map(({ name, key }) => (
        <Alert key={key} severity="warning" variant="outlined">
          {`${name} is connected to data already. Its data columns were not changed. `}
          {/* A new tab: the checked file stays on this screen */}
          <Link component={RouterLink} to={hrefOf(key)} target="_blank" rel="noopener" aria-label={`Change them in Knecta: ${name} (opens in a new tab)`}>
            Change them in Knecta
          </Link>
          .
        </Alert>
      ))}
    </>
  );
}
